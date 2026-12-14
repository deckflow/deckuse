import { expect, it } from 'vitest';
import {
  assertWriteSpace,
  InsufficientWorkspaceSpace,
  writeSpaceEstimate,
} from '../../src/workspace/storage.js';
it('rejects simulated low space before transactions, and accepts sufficient space', async () => {
  const base = { packageBytes: 10, historyBytes: 20 };
  const inspect = async () => ({
    ...base,
    sourceBytes: 100,
    retiredBytes: 9999,
    transactionBytes: 0,
    availableBytes: 1,
    nextWritePeakBytes: 0,
    retirementPolicy: '',
    recoveryPolicy: '',
  });
  await expect(assertWriteSpace('/unused', 100, inspect)).rejects.toBeInstanceOf(
    InsufficientWorkspaceSpace,
  );
  await expect(
    assertWriteSpace('/unused', 100, async () => ({
      ...(await inspect()),
      availableBytes: writeSpaceEstimate(100, 10, 20),
    })),
  ).resolves.toBeUndefined();
});
