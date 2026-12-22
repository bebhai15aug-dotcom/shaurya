import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Clock, KeyRound, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import type { CloudState, LicenseState } from "../types";

interface ActivationScreenProps {
  reason: string | null;
  onActivated: (state: LicenseState) => void;
}

function statusNote(state: CloudState): string | null {
  const device = state.device;
  if (!device) return null;
  if (device.status === "blocked") {
    return "This Mac is on hold. Contact Shaurya Sharma to turn it back on.";
  }
  if (device.status === "expired") {
    return device.expires
      ? `Your license ended on ${device.expires}. Contact Shaurya Sharma to renew it.`
      : "Your license ended. Contact Shaurya Sharma to renew it.";
  }
  return null;
}

export function ActivationScreen({ reason, onActivated }: ActivationScreenProps) {
  const [cloud, setCloud] = useState<CloudState | null>(null);
  const [mode, setMode] = useState<"request" | "key">("request");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"request" | "key" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlineNote, setOnlineNote] = useState<string | null>(null);

  const finish = useCallback(async () => {
    const state = await invoke<LicenseState>("get_license");
    if (state.active) {
      onActivated(state);
      return true;
    }
    return false;
  }, [onActivated]);

  const checkNow = useCallback(
    async (silent: boolean) => {
      if (!silent) {
        setBusy("check");
        setError(null);
      }
      try {
        const next = await invoke<CloudState>("cloud_sync");
        setCloud(next);
        setOnlineNote(next.online ? null : next.reason);
        if (next.device?.status === "active") {
          await finish();
        }
      } catch (caught) {
        if (!silent) setError(String(caught));
      } finally {
        if (!silent) setBusy(null);
      }
    },
    [finish],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const state = await invoke<CloudState>("cloud_status");
        if (!alive) return;
        setCloud(state);
        if (!state.configured) setMode("key");
        if (state.device?.status === "active") {
          const ok = await finish();
          if (!ok && alive) {
            await checkNow(true);
          }
        } else if (state.device) {
          await checkNow(true);
        }
      } catch {
        if (alive) setMode("key");
      }
    })();
    return () => {
      alive = false;
    };
  }, [finish, checkNow]);

  // While waiting for the owner, ask the server every few seconds.
  const waiting = cloud?.configured === true && cloud.device?.status === "pending";
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      void checkNow(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [waiting, checkNow]);

  const sendRequest = async () => {
    if (!name.trim()) {
      setError("Type your name first.");
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setError("Type a valid email address.");
      return;
    }
    setBusy("request");
    setError(null);
    try {
      const next = await invoke<CloudState>("cloud_register", {
        name: name.trim(),
        email: email.trim(),
      });
      setCloud(next);
      if (next.device?.status === "active") {
        await finish();
      }
    } catch (caught) {
      setError(String(caught));
    } finally {
      setBusy(null);
    }
  };

  const activate = async () => {
    const text = key.trim();
    if (!text) {
      setError("Paste your license key first.");
      return;
    }
    setBusy("key");
    setError(null);
    try {
      const state = await invoke<LicenseState>("activate_license", { key: text });
      if (state.active) {
        onActivated(state);
      } else {
        setError(state.reason ?? "This license key is not valid.");
      }
    } catch (caught) {
      setError(String(caught));
    } finally {
      setBusy(null);
    }
  };

  const device = cloud?.device ?? null;
  const holdNote = cloud ? statusNote(cloud) : null;
  const showKeyForm = mode === "key" || cloud?.configured === false;
  const showRequestForm = cloud?.configured === true && !device && !showKeyForm;
  const waitingView = waiting;
  const holdView = cloud?.configured === true && Boolean(device) && Boolean(holdNote);

  const subtitle = waitingView
    ? "Your request is with Shaurya Sharma. Keep Shaurya open on this Mac."
    : showRequestForm
      ? "Send a request from this Mac. Shaurya Sharma sees it and turns your copy on with one click."
      : holdView
        ? "This Mac cannot start Shaurya right now."
        : "Shaurya needs a license on this Mac. Paste the key you got, or open a key file.";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-shell text-ink">
      <div data-tauri-drag-region className="h-11 shrink-0" />

      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full items-center justify-center px-4 py-3 sm:px-6">
          <div className="w-full max-w-[440px]">
            <div className="mb-4 flex flex-col items-center text-center">
              <div className="grid h-14 w-14 place-items-center rounded-[16px] bg-accent text-[26px] font-semibold text-white shadow-card sm:h-16 sm:w-16 sm:rounded-[18px] sm:text-3xl">
                S
              </div>
              <h1 className="mt-3 text-[20px] font-semibold tracking-[-0.01em] text-ink sm:mt-4 sm:text-[22px]">
                {waitingView ? "Waiting for approval" : "Activate Shaurya"}
              </h1>
              <p className="mt-1.5 max-w-[360px] text-[12.5px] leading-relaxed text-muted sm:text-[13px]">
                {subtitle}
              </p>
            </div>

            <div className="rounded-[14px] border border-line bg-panel p-4 shadow-card">
              {reason && !error && showKeyForm && (
                <div className="mb-3 rounded-[9px] border border-line bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-muted">
                  {reason}
                </div>
              )}

              {cloud === null && (
                <div className="flex items-center justify-center gap-2 py-6 text-[12.5px] text-muted">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Checking this Mac…
                </div>
              )}

              {waitingView && device && (
                <div>
                  <div className="flex items-center gap-2 rounded-[10px] border border-[#E7D4A6] bg-[#FBF4E2] px-3 py-2 text-[12px] leading-relaxed text-[#7A5A12]">
                    <Clock className="h-4 w-4 shrink-0" />
                    <span>
                      Waiting for Shaurya Sharma to activate this Mac. This screen unlocks by
                      itself.
                    </span>
                  </div>
                  <div className="mt-3 space-y-1 rounded-[10px] border border-line bg-surface-2 px-3 py-2.5 text-[12px]">
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">Name</span>
                      <span className="font-medium text-ink">{device.name}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">Email</span>
                      <span className="selectable truncate font-medium text-ink">
                        {device.email}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">This Mac</span>
                      <span className="truncate text-right font-medium text-ink">
                        {[device.mac_model, device.os_version ? `macOS ${device.os_version}` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">Request ID</span>
                      <span className="selectable truncate font-mono text-[11px] text-ink">
                        {device.device_id.slice(0, 8).toUpperCase()}
                      </span>
                    </div>
                  </div>
                  {onlineNote && (
                    <div className="mt-2 rounded-[9px] border border-line bg-surface-2 px-3 py-2 text-[11.5px] leading-relaxed text-muted">
                      {onlineNote}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => void checkNow(false)}
                    disabled={busy !== null}
                    className="focus-ring mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-[10px] border border-line bg-panel px-4 text-[13px] font-medium text-ink transition hover:bg-raised disabled:opacity-45"
                  >
                    {busy === "check" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                    Check now
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("key");
                      setError(null);
                    }}
                    className="focus-ring mt-2 w-full rounded-lg px-2 py-1.5 text-center text-[12px] text-muted transition hover:text-ink"
                  >
                    I have a license key instead
                  </button>
                </div>
              )}

              {holdView && device && holdNote && (
                <div>
                  <div className="rounded-[9px] border border-danger/25 bg-danger/5 px-3 py-2 text-[12px] leading-relaxed text-danger">
                    {holdNote}
                  </div>
                  <div className="mt-3 space-y-1 rounded-[10px] border border-line bg-surface-2 px-3 py-2.5 text-[12px]">
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">Name</span>
                      <span className="font-medium text-ink">{device.name}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">Email</span>
                      <span className="selectable truncate font-medium text-ink">
                        {device.email}
                      </span>
                    </div>
                    {device.license_id && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted">License ID</span>
                        <span className="selectable font-mono text-[11px] text-ink">
                          {device.license_id}
                        </span>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void checkNow(false)}
                    disabled={busy !== null}
                    className="focus-ring mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-[10px] border border-line bg-panel px-4 text-[13px] font-medium text-ink transition hover:bg-raised disabled:opacity-45"
                  >
                    {busy === "check" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                    Check again
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("key");
                      setError(null);
                    }}
                    className="focus-ring mt-2 w-full rounded-lg px-2 py-1.5 text-center text-[12px] text-muted transition hover:text-ink"
                  >
                    I have a license key
                  </button>
                </div>
              )}

              {showRequestForm && (
                <div>
                  <label className="block">
                    <span className="mb-1.5 block text-[12px] font-medium text-muted">Your name</span>
                    <input
                      value={name}
                      onChange={(event) => {
                        setName(event.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="Aarav Sharma"
                      className="focus-ring h-10 w-full rounded-[10px] border border-line bg-surface-2 px-3 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                    />
                  </label>
                  <label className="mt-3 block">
                    <span className="mb-1.5 block text-[12px] font-medium text-muted">Your email</span>
                    <input
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        if (error) setError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void sendRequest();
                        }
                      }}
                      placeholder="you@email.com"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      className="focus-ring h-10 w-full rounded-[10px] border border-line bg-surface-2 px-3 text-[13px] text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                    />
                  </label>

                  {error && (
                    <div className="mt-2 rounded-[9px] border border-danger/25 bg-danger/5 px-3 py-2 text-[12px] leading-relaxed text-danger">
                      {error}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void sendRequest()}
                    disabled={busy !== null}
                    className="focus-ring mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-white shadow-card transition hover:bg-accentHover disabled:opacity-45"
                  >
                    {busy === "request" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    {busy === "request" ? "Sending…" : "Request a license"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("key");
                      setError(null);
                    }}
                    className="focus-ring mt-2 w-full rounded-lg px-2 py-1.5 text-center text-[12px] text-muted transition hover:text-ink"
                  >
                    I already have a license key
                  </button>
                </div>
              )}

              {showKeyForm && cloud !== null && (
                <div>
                  <label className="block">
                    <span className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-muted">
                      <KeyRound className="h-3.5 w-3.5" />
                      License key
                    </span>
                    <textarea
                      value={key}
                      onChange={(event) => {
                        setKey(event.target.value);
                        if (error) setError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          void activate();
                        }
                      }}
                      placeholder="SHRY1.…"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      rows={4}
                      className="focus-ring min-h-[72px] w-full resize-y rounded-[10px] border border-line bg-surface-2 p-2.5 font-mono text-[11.5px] leading-relaxed text-ink outline-none transition placeholder:text-placeholder focus:border-lineStrong"
                    />
                  </label>

                  {error && (
                    <div className="mt-2 rounded-[9px] border border-danger/25 bg-danger/5 px-3 py-2 text-[12px] leading-relaxed text-danger">
                      {error}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void activate()}
                    disabled={busy !== null || key.trim().length === 0}
                    className="focus-ring mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-accent px-4 text-[13px] font-medium text-white shadow-card transition hover:bg-accentHover disabled:opacity-45"
                  >
                    {busy === "key" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    {busy === "key" ? "Activating…" : "Activate"}
                  </button>
                  {cloud?.configured && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode("request");
                        setError(null);
                      }}
                      className="focus-ring mt-2 w-full rounded-lg px-2 py-1.5 text-center text-[12px] text-muted transition hover:text-ink"
                    >
                      Request a license from this Mac instead
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="mt-3 space-y-1.5 px-1">
              <p className="flex items-start gap-2 text-[12px] leading-relaxed text-faint">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                Your projects and chats stay on this Mac. Only your name, email, Mac model and app
                activity go to the license server.
              </p>
              <p className="flex items-start gap-2 text-[12px] leading-relaxed text-faint">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                Each copy is turned on by Shaurya Sharma. A copied app will not work without
                activation.
              </p>
            </div>

            <p className="mt-4 text-center text-[12px] text-faint">
              Need a license? Contact Shaurya Sharma.
            </p>
          </div>
        </div>
      </div>

      <div className="shrink-0 px-4 pb-3 text-center text-[11px] text-faint sm:text-right">
        Copyright © 2026 Shaurya Sharma
      </div>
    </div>
  );
}
