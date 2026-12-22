use base64::{engine::general_purpose::STANDARD, Engine as _};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct PtyRegistry {
    sessions: Mutex<HashMap<String, PtySession>>,
}

impl PtyRegistry {
    pub async fn create(
        &self,
        app: AppHandle,
        id: &str,
        cwd: &Path,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        {
            let sessions = self.sessions.lock().await;
            if sessions.contains_key(id) {
                return Ok(());
            }
        }

        let size = PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|error| format!("Could not open a terminal: {error}"))?;

        let mut command = CommandBuilder::new("/bin/zsh");
        command.arg("-l");
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");

        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| format!("Could not start zsh: {error}"))?;
        drop(pair.slave);

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| format!("Could not read the terminal: {error}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| format!("Could not write to the terminal: {error}"))?;
        let killer = child.clone_killer();

        let reader_app = app.clone();
        let reader_id = id.to_string();
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buffer = [0u8; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(count) => {
                        let encoded = STANDARD.encode(&buffer[..count]);
                        let _ = reader_app.emit(
                            "pty:data",
                            json!({ "id": reader_id, "data": encoded }),
                        );
                    }
                    Err(_) => break,
                }
            }
        });

        let wait_app = app.clone();
        let wait_id = id.to_string();
        std::thread::spawn(move || {
            let code = match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(_) => -1,
            };
            let _ = wait_app.emit(
                "pty:exit",
                json!({ "id": wait_id, "code": code }),
            );
        });

        self.sessions.lock().await.insert(
            id.to_string(),
            PtySession {
                master: pair.master,
                writer,
                killer,
            },
        );
        Ok(())
    }

    pub async fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let mut sessions = self.sessions.lock().await;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| "This terminal is not open.".to_string())?;
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|_| session.writer.flush())
            .map_err(|error| format!("Could not write to the terminal: {error}"))
    }

    pub async fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let sessions = self.sessions.lock().await;
        let Some(session) = sessions.get(id) else {
            return Ok(());
        };
        session
            .master
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("Could not resize the terminal: {error}"))
    }

    pub async fn kill(&self, id: &str) {
        let removed = self.sessions.lock().await.remove(id);
        if let Some(mut session) = removed {
            let _ = session.killer.kill();
        }
    }

    pub async fn kill_all(&self) {
        let mut sessions = self.sessions.lock().await;
        for (_, mut session) in sessions.drain() {
            let _ = session.killer.kill();
        }
    }
}
