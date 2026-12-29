import type { AgentTab, GitInfo, Run, Settings, SettingsView } from "../types";
import { activeProvider, modelLabel } from "../lib/providers";
import { contextFill, formatTokens } from "../lib/format";
import { AlertTriangle, GitBranch } from "lucide-react";

interface StatusBarProps {
  git: GitInfo | null;
  settings: SettingsView | null;
  tab: AgentTab | null;
  lastRun: Run | null;
  running: boolean;
  onUpdateSettings: (next: Settings) => Promise<void>;
}

const TEMPERATURES = [0, 0.2, 0.5, 0.8, 1];

export function StatusBar({
  git,
  settings,
  tab,
  lastRun,
  running,
  onUpdateSettings,
}: StatusBarProps) {
  const provider = activeProvider(settings);
  const failovers = lastRun?.stats?.failovers ?? 0;
  const tokens = lastRun?.stats?.total_tokens ?? 0;
  const fill = contextFill(lastRun?.stats);
  const temperatures = [...new Set([...TEMPERATURES, settings?.temperature ?? 0.2])].sort(
    (left, right) => left - right,
  );

  return (
    <footer className="flex h-7 shrink-0 items-center gap-2 border-t border-line bg-shell px-3 text-[11px] text-faint">
      <span className="flex items-center gap-1.5">
        <GitBranch className="h-3 w-3" />
        <span className="max-w-[150px] truncate font-mono text-muted">
          {git?.is_repo ? git.branch ?? "detached" : "no git"}
        </span>
        {git?.dirty && <span className="h-1 w-1 rounded-full bg-accent" />}
      </span>

      {tab?.worktree && (
        <span className="rounded-lg border border-accent/25 bg-accent/10 px-1.5 text-[11px] text-accentSoft">
          worktree
        </span>
      )}

      <span className="hidden max-w-[260px] truncate text-faint/80 lg:block">{tab?.root}</span>

      <div className="ml-auto flex items-center gap-3">
        {running && (
          <span className="flex items-center gap-1 text-accentSoft">
            <span className="h-1.5 w-1.5 animate-pulseSoft rounded-full bg-accent" />
            running
          </span>
        )}

        {tokens > 0 && (
          <span className="hidden text-faint sm:block" title="Tokens used in the last turn">
            {formatTokens(tokens)} tok
          </span>
        )}

        {fill !== null && lastRun?.stats && (
          <span
            className={`hidden sm:block ${fill >= 80 ? "text-accentSoft" : "text-faint"}`}
            title={`The last step read ${formatTokens(
              lastRun.stats.context_used ?? 0,
            )} of the ${formatTokens(lastRun.stats.context_tokens ?? 0)} context window.`}
          >
            ctx {fill}%
          </span>
        )}

        {provider ? (
          <span
            className="flex max-w-[220px] items-center gap-1.5"
            title={`${provider.name} · ${provider.model}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                provider.api_key.trim() ? "bg-accent" : "bg-faint/60"
              }`}
            />
            <span className="max-w-[160px] truncate text-muted">{modelLabel(provider)}</span>
          </span>
        ) : (
          <span className="text-faint">no model</span>
        )}

        {failovers > 0 ? (
          <span
            className="flex items-center gap-1 rounded-lg border border-accent/25 bg-accent/10 px-1.5 py-0.5 text-[11px] text-accentSoft"
            title="A provider failed, so the next ready provider was used."
          >
            <AlertTriangle className="h-2.5 w-2.5" />
            failover ×{failovers}
          </span>
        ) : (
          <span className="hidden text-faint/70 md:block">direct</span>
        )}

        {settings && (
          <select
            value={String(settings.temperature)}
            onChange={(event) =>
              void onUpdateSettings({
                ...settings,
                temperature: Number(event.target.value),
              }).catch(() => undefined)
            }
            className="focus-ring h-5 rounded-lg border border-line bg-transparent px-1 text-[11px] text-muted outline-none"
            title="Temperature"
          >
            {temperatures.map((value) => (
              <option key={value} value={String(value)}>
                temp {value}
              </option>
            ))}
          </select>
        )}
      </div>
    </footer>
  );
}
