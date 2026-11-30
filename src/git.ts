import { execFile } from "node:child_process";

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`git ${args.join(" ")} fehlgeschlagen: ${stderr.trim() || err.message}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

export interface Git {
  currentBranch(): Promise<string>;
  branchExists(name: string): Promise<boolean>;
  checkout(name: string): Promise<void>;
  createBranch(name: string, from: string): Promise<void>;
  /** Geänderte, neue und gelöschte Dateien (ohne ignorierte), relativ zum Repo-Root. */
  changedFiles(): Promise<string[]>;
  isClean(): Promise<boolean>;
  /** `"all"` committet alles im Arbeitsverzeichnis, ein Pfad-Array nur diese Dateien. */
  commit(paths: "all" | string[], message: string): Promise<void>;
  /** Verwirft alle uncommitteten Änderungen und entfernt neue Dateien (ignorierte bleiben). */
  discardAll(): Promise<void>;
  /** Anzahl Commits auf dem aktuellen Branch, die `base` nicht enthält. */
  commitsAhead(base: string): Promise<number>;
  deleteBranch(name: string): Promise<void>;
}

export function createGit(cwd: string): Git {
  const changedFiles = async (): Promise<string[]> => {
    const out = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const parts = out.split("\0").filter(Boolean);
    const files: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      files.push(entry.slice(3));
      // Umbenennungen und Kopien enthalten den Ursprungspfad als eigenen Eintrag.
      if (entry[0] === "R" || entry[0] === "C") i++;
    }
    return files;
  };

  return {
    async currentBranch() {
      return (await git(cwd, ["branch", "--show-current"])).trim();
    },
    async branchExists(name) {
      try {
        await git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
        return true;
      } catch {
        return false;
      }
    },
    async checkout(name) {
      await git(cwd, ["checkout", name]);
    },
    async createBranch(name, from) {
      await git(cwd, ["checkout", "-b", name, from]);
    },
    changedFiles,
    async isClean() {
      return (await changedFiles()).length === 0;
    },
    async commit(paths, message) {
      if (paths === "all") {
        await git(cwd, ["add", "-A"]);
        await git(cwd, ["commit", "-m", message]);
      } else {
        await git(cwd, ["add", "--", ...paths]);
        await git(cwd, ["commit", "-m", message, "--", ...paths]);
      }
    },
    async discardAll() {
      await git(cwd, ["reset", "--hard", "HEAD"]);
      await git(cwd, ["clean", "-fd"]);
    },
    async commitsAhead(base) {
      return Number((await git(cwd, ["rev-list", "--count", `${base}..HEAD`])).trim());
    },
    async deleteBranch(name) {
      await git(cwd, ["branch", "-D", name]);
    },
  };
}
