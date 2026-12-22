import { BadgeCheck, KeyRound, TriangleAlert, X } from "lucide-react";
import type { LicenseState } from "../types";
import { expiryWarning, prettyLicenseDate } from "../lib/license";

interface LicenseModalProps {
  state: LicenseState;
  onClose: () => void;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line py-2.5 last:border-b-0">
      <span className="shrink-0 text-[12px] text-muted">{label}</span>
      <span className="selectable min-w-0 break-words text-right text-[13px] font-medium text-ink">
        {value}
      </span>
    </div>
  );
}

export function LicenseModal({ state, onClose }: LicenseModalProps) {
  const info = state.license;
  const initial = (info?.name || "S").trim().slice(0, 1).toUpperCase();
  const warning = expiryWarning(info);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-5 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="slide-up max-h-[90vh] w-full max-w-[440px] overflow-y-auto rounded-[12px] border border-line bg-panel shadow-pop">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="text-[14px] font-semibold text-ink">License details</h2>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            aria-label="Close"
            className="focus-ring ml-auto grid h-7 w-7 place-items-center rounded-lg text-faint transition hover:bg-raised hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4">
          {info ? (
            <>
              <div className="mb-3 flex items-center gap-3 rounded-[10px] border border-line bg-surface-2 p-3">
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent text-[16px] font-semibold text-white">
                  {initial}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-semibold text-ink">
                    {info.name}
                  </div>
                  <div className="truncate text-[12px] text-muted">
                    {info.email || "No email on file"}
                  </div>
                </div>
                <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-accent/10 px-2 py-1 text-[11px] font-medium text-accentSoft">
                  <BadgeCheck className="h-3.5 w-3.5" />
                  Active
                </span>
              </div>

              {warning && (
                <div className="mb-3 flex items-start gap-2 rounded-[10px] border border-[#E7D4A6] bg-[#FBF4E2] px-3 py-2 text-[12px] leading-relaxed text-[#7A5A12]">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{warning.detail}</span>
                </div>
              )}

              <div className="px-1">
                <Row label="Plan" value={info.plan || "Personal"} />
                <Row label="License ID" value={info.id} />
                <Row label="Issued" value={prettyLicenseDate(info.issued)} />
                <Row label="Expires" value={prettyLicenseDate(info.expires)} />
                {state.key_hint && <Row label="Key" value={state.key_hint} />}
              </div>

              <div className="mt-3 flex items-start gap-2 rounded-[10px] border border-line bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-muted">
                <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                <span>
                  This license is verified on this Mac. Keep your key private. A
                  valid license is needed to start Shaurya.
                </span>
              </div>
            </>
          ) : (
            <div className="rounded-[10px] border border-line bg-surface-2 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
              {state.reason ?? "No license is activated on this Mac."}
            </div>
          )}
        </div>

        <div className="flex justify-end border-t border-line px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="focus-ring h-8 rounded-lg border border-line bg-panel px-3 text-[12px] font-medium text-ink transition hover:bg-raised"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
