import { lstat, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
export async function storageBytes(path: string): Promise<number> {
  try {
    const st = await lstat(path);
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.size;
    const sizes = await Promise.all(
      (await readdir(path)).map((name) => storageBytes(join(path, name))),
    );
    return sizes.reduce((a, b) => a + b, 0);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw cause;
  }
}
export function writeSpaceEstimate(
  sourceBytes: number,
  packageBytes: number,
  historyBytes: number,
) {
  return 4 * sourceBytes + 3 * packageBytes + historyBytes + 16 * 1024 * 1024;
}
export class InsufficientWorkspaceSpace extends Error {
  constructor(
    readonly availableBytes: number,
    readonly requiredBytes: number,
  ) {
    super('Insufficient workspace space for conservative write peak; no transaction started');
  }
}
export async function workspaceStorage(root: string) {
  const [source, pkg, history, retired, staging, fs] = await Promise.all([
    storageBytes(join(root, 'source')),
    storageBytes(join(root, 'package.pptx')),
    storageBytes(join(root, '.git')),
    storageBytes(join(root, '.deckuse-trash')),
    storageBytes(join(root, '.deckuse/transaction')),
    statfs(root),
  ]);
  return {
    sourceBytes: source,
    packageBytes: pkg,
    historyBytes: history,
    retiredBytes: retired,
    transactionBytes: staging,
    availableBytes: fs.bavail * fs.bsize,
    nextWritePeakBytes: writeSpaceEstimate(source, pkg, history),
    retirementPolicy: 'preserved; no automatic deletion',
    recoveryPolicy: 'transaction files and undo history are not reclaimable by this report',
  };
}
export async function assertWriteSpace(
  root: string,
  sourceBytes: number,
  inspect: (
    root: string,
  ) => Promise<{ packageBytes: number; historyBytes: number; availableBytes: number }> = async (
    root,
  ) => {
    const [pkg, history, fs] = await Promise.all([
      storageBytes(join(root, 'package.pptx')),
      storageBytes(join(root, '.deckuse')),
      statfs(root),
    ]);
    return { packageBytes: pkg, historyBytes: history, availableBytes: fs.bavail * fs.bsize };
  },
) {
  const storage = await inspect(root);
  const required = writeSpaceEstimate(sourceBytes, storage.packageBytes, storage.historyBytes);
  if (storage.availableBytes < required)
    throw new InsufficientWorkspaceSpace(storage.availableBytes, required);
}
