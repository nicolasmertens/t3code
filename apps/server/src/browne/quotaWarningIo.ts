// @effect-diagnostics nodeBuiltinImport:off - ssh and Python bridges invoke child processes like conditionWatchIo.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import type { ExternalRouterHealthRecord } from "./quotaWarningEngine.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const DEFAULT_MACMINI_HOST = "macmini";
const DEFAULT_CHARLIE_TO = "19299775000@s.whatsapp.net";
const DEFAULT_CHARLIE_SOURCE = "watch";
const SSH_TIMEOUT_MS = 15_000;
const SSH_MAX_BUFFER_BYTES = 1024 * 1024;

const FETCH_HEALTH_PY = `
import glob, json, os
d = os.path.expanduser("~/.local/state/fleet-codex-routing/health")
out = {}
if os.path.isdir(d):
    for p in sorted(glob.glob(os.path.join(d, "*.json"))):
        name = os.path.basename(p)
        if name.startswith("."):
            continue
        try:
            with open(p, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                prov = str(data.get("provider") or name[:-5])
                out[prov] = data
        except Exception:
            pass
print(json.dumps(out))
`;
const FETCH_HEALTH_PY_B64 = Buffer.from(FETCH_HEALTH_PY, "utf8").toString("base64");

const SEND_CHARLIE_PY = `
import base64, json, pathlib, sys
payload = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))
sys.path.insert(0, str(pathlib.Path.home() / "system-architecture/services/charlie"))
import gate
res = gate.send(source=payload["source"], to=payload["to"], text=payload["text"])
print(json.dumps({"ok": bool(res.get("ok"))}))
`;
const SEND_CHARLIE_PY_B64 = Buffer.from(SEND_CHARLIE_PY, "utf8").toString("base64");

export interface QuotaWarningIo {
  readonly fetchRouterHealth: () => Promise<Readonly<
    Record<string, ExternalRouterHealthRecord>
  > | null>;
  readonly sendCharlieWhatsApp: (text: string) => Promise<boolean>;
}

async function fetchMacminiRouterHealth(options?: {
  readonly host?: string;
}): Promise<Readonly<Record<string, ExternalRouterHealthRecord>> | null> {
  const host = options?.host ?? DEFAULT_MACMINI_HOST;
  const remote = `python3 -c "import base64;exec(base64.b64decode('${FETCH_HEALTH_PY_B64}'))"`;
  try {
    const result = await execFileAsync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", host, remote],
      { timeout: SSH_TIMEOUT_MS, maxBuffer: SSH_MAX_BUFFER_BYTES, encoding: "utf8" },
    );
    const parsed = JSON.parse(result.stdout.trim()) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, ExternalRouterHealthRecord>;
  } catch {
    return null;
  }
}

async function sendCharlieWhatsApp(
  text: string,
  options?: {
    readonly host?: string;
    readonly to?: string;
    readonly source?: string;
  },
): Promise<boolean> {
  const host = options?.host ?? DEFAULT_MACMINI_HOST;
  const payloadB64 = Buffer.from(
    JSON.stringify({
      source: options?.source ?? DEFAULT_CHARLIE_SOURCE,
      to: options?.to ?? DEFAULT_CHARLIE_TO,
      text,
    }),
    "utf8",
  ).toString("base64");
  const remote = `python3 -c "import base64,sys;exec(base64.b64decode('${SEND_CHARLIE_PY_B64}'))" '${payloadB64}'`;
  try {
    const result = await execFileAsync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", host, remote],
      { timeout: SSH_TIMEOUT_MS, maxBuffer: SSH_MAX_BUFFER_BYTES, encoding: "utf8" },
    );
    const parsed = JSON.parse(result.stdout.trim()) as { readonly ok?: unknown };
    return parsed.ok === true;
  } catch {
    return false;
  }
}

export const defaultQuotaWarningIo: QuotaWarningIo = {
  fetchRouterHealth: () => fetchMacminiRouterHealth(),
  sendCharlieWhatsApp: (text) => sendCharlieWhatsApp(text),
};
