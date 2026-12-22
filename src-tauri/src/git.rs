use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Default, Serialize)]
pub struct GitInfo {
    pub is_repo: bool,
    pub toplevel: Option<String>,
    pub branch: Option<String>,
    pub dirty: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeInfo {
    pub name: String,
    pub path: String,
    pub branch: String,
    pub base: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MergeResult {
    pub merged: bool,
    pub message: String,
    pub branch: String,
}

fn output(root: &Path, args: &[&str]) -> Result<(bool, String, String)> {
    let result = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .context("Could not start git. Is Git installed?")?;
    let stdout = String::from_utf8_lossy(&result.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
    Ok((result.status.success(), stdout, stderr))
}

fn git(root: &Path, args: &[&str]) -> Result<String> {
    let (ok, stdout, stderr) = output(root, args)?;
    if !ok {
        bail!("{}", if stderr.is_empty() { stdout } else { stderr });
    }
    Ok(stdout)
}

pub fn info(root: &Path) -> GitInfo {
    let mut info = GitInfo::default();
    let (ok, stdout, _) = match output(root, &["rev-parse", "--is-inside-work-tree"]) {
        Ok(value) => value,
        Err(_) => return info,
    };
    if !ok || !stdout.trim().eq_ignore_ascii_case("true") {
        return info;
    }
    info.is_repo = true;
    info.toplevel = output(root, &["rev-parse", "--show-toplevel"])
        .ok()
        .and_then(|(ok, stdout, _)| if ok { Some(stdout) } else { None });
    info.branch = output(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .and_then(|(ok, stdout, _)| if ok { Some(stdout) } else { None });
    info.dirty = output(root, &["status", "--porcelain"])
        .ok()
        .map(|(ok, stdout, _)| ok && !stdout.trim().is_empty())
        .unwrap_or(false);
    info
}

/// A short working-tree summary for the agent prompt. Empty when the folder
/// is not a Git repository.
pub fn status_text(root: &Path) -> String {
    let info = info(root);
    if !info.is_repo {
        return String::new();
    }
    let mut out = String::new();
    out.push_str(&format!(
        "Branch: {}\n",
        info.branch.unwrap_or_else(|| "(detached)".to_string())
    ));
    match output(root, &["status", "--porcelain"]) {
        Ok((ok, stdout, _)) if ok && !stdout.trim().is_empty() => {
            out.push_str("Changed files:\n");
            for line in stdout.lines().take(60) {
                out.push_str(line);
                out.push('\n');
            }
        }
        Ok(_) => out.push_str("Working tree is clean.\n"),
        Err(_) => {}
    }
    clip(&out, 4_000)
}

fn slugify(label: &str) -> String {
    let mut out: String = label
        .to_lowercase()
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character
            } else {
                '-'
            }
        })
        .collect();
    while out.contains("--") {
        out = out.replace("--", "-");
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "session".to_string()
    } else {
        out.chars().take(24).collect()
    }
}

pub fn create_worktree(
    root: &Path,
    worktrees_dir: &Path,
    label: &str,
) -> Result<WorktreeInfo> {
    let info = info(root);
    if !info.is_repo {
        bail!("This project is not a Git repository. Run `git init` first.");
    }
    let base = info.branch.clone().unwrap_or_else(|| "HEAD".to_string());
    let repo_name = root
        .file_name()
        .map(|value| slugify(&value.to_string_lossy()))
        .unwrap_or_else(|| "project".to_string());
    let token = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let slug = slugify(label);
    let branch = format!("shaurya/{slug}-{token}");
    let path = worktrees_dir.join(format!("{repo_name}-{slug}-{token}"));

    fs::create_dir_all(worktrees_dir).context("Could not create the worktree folder.")?;
    let path_string = path.to_string_lossy().to_string();
    let base_ref = if base == "HEAD" { "HEAD" } else { base.as_str() };
    git(
        root,
        &["worktree", "add", "-b", &branch, &path_string, base_ref],
    )
    .with_context(|| format!("Could not create a worktree for branch {branch}."))?;

    Ok(WorktreeInfo {
        name: slug,
        path: path_string,
        branch,
        base,
    })
}

pub fn merge_worktree(
    root: &Path,
    worktree: &Path,
    branch: &str,
    title: &str,
) -> Result<MergeResult> {
    if !worktree.exists() {
        bail!("The worktree folder is missing.");
    }
    let commit_message = format!("Shaurya: {}", clip(title, 72));
    git(worktree, &["add", "-A"])?;
    let (clean, _, _) = output(worktree, &["diff", "--cached", "--quiet"])?;
    if clean {
        return Ok(MergeResult {
            merged: false,
            message: "No file changes to merge.".to_string(),
            branch: branch.to_string(),
        });
    }

    let committed = git(worktree, &["commit", "-m", &commit_message]);
    let committed = match committed {
        Ok(_) => Ok(()),
        Err(_) => git(
            worktree,
            &[
                "-c",
                "user.name=Shaurya",
                "-c",
                "user.email=shaurya@localhost",
                "commit",
                "-m",
                &commit_message,
            ],
        )
        .map(|_| ()),
    };
    committed.context("Could not commit the worktree changes.")?;

    let merge_message = format!("Merge Shaurya session: {}", clip(title, 72));
    let result = output(
        root,
        &["merge", "--no-ff", branch, "-m", &merge_message],
    )?;
    if !result.0 {
        let _ = output(root, &["merge", "--abort"]);
        let detail = if result.2.is_empty() { result.1 } else { result.2 };
        bail!(
            "Merge stopped. The main branch may have conflicting changes.\n{}",
            clip(&detail, 1200)
        );
    }

    Ok(MergeResult {
        merged: true,
        message: clip(&result.1, 1200),
        branch: branch.to_string(),
    })
}

pub fn remove_worktree(root: &Path, worktree: &Path, force: bool) -> Result<()> {
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    let path_string = worktree.to_string_lossy().to_string();
    args.push(&path_string);
    git(root, &args)?;
    let _ = git(root, &["worktree", "prune"]);
    Ok(())
}

/// Working tree diff for the /review command. Includes untracked files.
pub fn diff_for_review(root: &Path) -> Result<String> {
    let info = info(root);
    if !info.is_repo {
        bail!("This project is not a Git repository.");
    }
    let mut text = String::new();
    if let Ok(diff) = git(root, &["diff", "HEAD", "--no-color"]) {
        text.push_str(&diff);
    }
    if let Ok(status) = git(root, &["status", "--porcelain"]) {
        for line in status.lines() {
            let Some(path) = line.strip_prefix("?? ") else {
                continue;
            };
            let full = root.join(path.trim());
            if let Ok(bytes) = fs::read(&full) {
                if bytes.len() <= 120_000 && !bytes.iter().take(2000).any(|byte| *byte == 0) {
                    text.push_str(&format!(
                        "\n--- new file: {}\n{}\n",
                        path.trim(),
                        String::from_utf8_lossy(&bytes)
                    ));
                    if text.chars().count() > 28_000 {
                        break;
                    }
                }
            }
        }
    }
    if text.trim().is_empty() {
        return Ok("No changes in the working tree.".to_string());
    }
    Ok(clip(&text, 30_000))
}

/// Make a git repo for a project that has none and commit the whole turn.
/// A `.gitignore` with the usual heavy folders is written when the project
/// has none. Returns the short commit hash.
pub fn init_and_commit(root: &Path, message: &str) -> Result<String> {
    if !root.join(".git").exists() {
        git(root, &["init", "-q", "-b", "main"])?;
        let ignore = root.join(".gitignore");
        if !ignore.exists() {
            let _ = fs::write(
                &ignore,
                "node_modules/\nvendor/\ntarget/\ndist/\nbuild/\n.DS_Store\n.shaurya/\n*.log\n",
            );
        }
    }
    git(root, &["add", "-A"])?;
    let (ok, _, stderr) = output(root, &["commit", "-q", "-m", message])?;
    if !ok && !stderr.contains("nothing to commit") {
        let (ok2, _, stderr2) = output(
            root,
            &[
                "-c",
                "user.name=Shaurya",
                "-c",
                "user.email=shaurya@localhost",
                "commit",
                "-q",
                "-m",
                message,
            ],
        )?;
        if !ok2 && !stderr2.contains("nothing to commit") {
            bail!("{}", if stderr2.is_empty() { stderr } else { stderr2 });
        }
    }
    git(root, &["rev-parse", "--short", "HEAD"])
}

pub fn worktrees_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("worktrees")
}

fn clip(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let clipped: String = text.chars().take(max_chars).collect();
    format!("{clipped}\n… [truncated]")
}
