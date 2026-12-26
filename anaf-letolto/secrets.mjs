// The secrets of the downloader, on this Mac only: one folder (700), one file per secret (600), outside every repo.
//   app.json    Client ID, Client Secret and callback address of the application registered at ANAF
//   token.json  the token pair of the login
//   inbox.json  the address of the Management system and the key of its /api/szamla-anaf endpoint
// A file that anyone else could read is refused, not repaired: it may have been read already.
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DIR = process.env.ANAF_DIR || join(homedir(), ".config", "anaf-letolto");
export class SecretError extends Error { constructor(code) { super(code); this.name = "SecretError"; this.code = code; } }

const mine = st => st.uid === process.getuid() && (st.mode & 0o077) === 0;

function openDir(dir, create) {
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  let st;
  try { st = lstatSync(dir); } catch { throw new SecretError("no_folder"); }
  if (!st.isDirectory() || !mine(st)) throw new SecretError("folder_open_to_others");
  for (let at = realpathSync(dir); ; at = dirname(at)) {
    let repo = true;
    try { lstatSync(join(at, ".git")); } catch { repo = false; }
    if (repo) throw new SecretError("inside_a_repo");
    if (at === dirname(at)) return;
  }
}

export function readSecret(name, dir = DIR) {
  try { openDir(dir, false); } catch (e) { if (e.code === "no_folder") return null; throw e; }
  let fd;
  try { fd = openSync(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { if (e.code === "ENOENT") return null; throw new SecretError("cannot_read"); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || !mine(st)) throw new SecretError("file_open_to_others");
    try { return JSON.parse(readFileSync(fd, "utf8")); } catch { throw new SecretError("damaged"); }
  } finally { closeSync(fd); }
}

/** Whole or not at all: a power cut may not leave half a token behind. */
export function writeSecret(name, value, dir = DIR) {
  openDir(dir, true);
  const tmp = join(dir, `.${name}.${process.pid}`);
  try { unlinkSync(tmp); } catch { /* none left behind */ }
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, join(dir, name));
}

/** One run at a time: two renewals at once could make each other's refresh token useless. Returns the release. */
export function lock(dir = DIR) {
  openDir(dir, true);
  const file = join(dir, "lock"), own = join(dir, `.lock.${process.pid}`);
  try { unlinkSync(own); } catch { /* none */ }
  const fd = openSync(own, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); }
  try {
    for (let k = 0; k < 2; k++) {
      try { linkSync(own, file); return () => { try { if (readFileSync(file, "utf8") === String(process.pid)) unlinkSync(file); } catch { /* gone */ } }; }
      catch (e) { if (e.code !== "EEXIST") throw e; }
      let alive = true;
      try { process.kill(Number(readFileSync(file, "utf8")) || -1, 0); } catch (e) { alive = e.code === "EPERM"; }
      if (alive) break;
      try { unlinkSync(file); } catch { /* somebody else took it away */ }
    }
  } finally { unlinkSync(own); }
  throw new SecretError("already_running");
}

/** A line typed on the terminal that is never shown, not even as stars. */
export function askHidden(question, { input = process.stdin, output = process.stderr } = {}) {
  if (!input.isTTY) throw new SecretError("needs_a_terminal"); // piped in, it would stand in the shell's history
  output.write(question);
  return new Promise((done, fail) => {
    let typed = "";
    const end = (fn, v) => { input.setRawMode(false); input.pause(); input.off("data", onData); output.write("\n"); fn(v); };
    const onData = chunk => {
      for (const c of chunk.toString("utf8").replace(/\x1b\[20[01]~/g, "")) {
        if (c === "\r" || c === "\n") return end(done, typed.trim());
        if (c === "\x03" || c === "\x04") return end(fail, new SecretError("cancelled"));
        if (c === "\x7f" || c === "\b") typed = typed.slice(0, -1);
        else if (c >= " ") typed += c;
      }
    };
    input.setRawMode(true); input.resume(); input.on("data", onData);
  });
}
