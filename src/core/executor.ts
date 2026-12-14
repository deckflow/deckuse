import { WorkspaceLockError } from '../workspace/lock.js';
import {
  AdapterRegistry,
  type AdapterContext,
  type AdapterResolver,
  type FormatAdapter,
} from './adapter.js';
import { commandSchema, err, type Command, type Result } from './schema.js';

export interface ExecutorOptions {
  readonly context?: AdapterContext;
  readonly resolveAdapter?: AdapterResolver;
}
export class Executor {
  readonly #workspaceAdapters = new Map<string, FormatAdapter>();
  constructor(
    readonly registry: AdapterRegistry,
    readonly options: ExecutorOptions = {},
  ) {}
  async execute(input: unknown): Promise<Result<unknown>> {
    if (
      typeof input === 'object' &&
      input !== null &&
      'version' in input &&
      (input as { version?: unknown }).version !== undefined &&
      (input as { version?: unknown }).version !== '2.0'
    ) {
      return err(
        'UNSUPPORTED_VERSION',
        `Unsupported protocol version: ${String((input as { version?: unknown }).version)}`,
        [],
        { hint: 'Use version "2.0". Protocol 1.0 workspaces must be re-initialized.' },
      );
    }
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success) {
      const diagnostics = parsed.error.issues.map((issue) => ({
        severity: 'error' as const,
        code: 'SCHEMA_VALIDATION',
        message: issue.message,
        path: issue.path.map((segment) =>
          typeof segment === 'symbol' ? (segment.description ?? segment.toString()) : segment,
        ),
      }));
      const first = diagnostics[0];
      const pathLabel =
        first?.path && first.path.length > 0 ? `${first.path.map(String).join('.')}: ` : '';
      const detail = first ? `${pathLabel}${first.message}` : 'invalid input';
      const extra =
        diagnostics.length > 1 ? ` (+${String(diagnostics.length - 1)} more issue(s))` : '';
      return err(
        'INVALID_COMMAND',
        `Command failed schema validation: ${detail}${extra}`,
        diagnostics,
      );
    }
    const command = parsed.data;
    if (command.type === 'init') {
      if (command.format === 'potm' || command.format === 'pptm')
        return err(
          'FORMAT_NOT_SUPPORTED',
          'Macro-enabled presentation templates are not supported; save a macro-free PPTX in PowerPoint.',
        );
      if (command.format === 'potx' && command.options?.['fromTemplate'] !== true)
        return err(
          'FORMAT_NOT_SUPPORTED',
          'Use init <template.potx> <workspace> --from-template, or create a presentation from the template in PowerPoint and save as PPTX.',
        );
      const adapter = this.registry.get(command.format === 'potx' ? 'pptx' : command.format);
      if (!adapter)
        return err('FORMAT_NOT_SUPPORTED', `No adapter registered for format: ${command.format}`);
      const result = await this.#safely(() => adapter.init(command, this.options.context ?? {}));
      if (result.ok) this.#workspaceAdapters.set(command.workspaceId, adapter);
      return result;
    }
    return this.#safely(async () => {
      const adapter =
        this.#workspaceAdapters.get(command.workspaceId) ??
        (await this.options.resolveAdapter?.(command.workspaceId, this.options.context ?? {}));
      if (adapter) this.#workspaceAdapters.set(command.workspaceId, adapter);
      if (!adapter)
        return err('WORKSPACE_NOT_FOUND', `Workspace is not initialized: ${command.workspaceId}`);
      return adapter.execute(command, this.options.context ?? {});
    });
  }
  async #safely(operation: () => Promise<Result<unknown>>): Promise<Result<unknown>> {
    try {
      return await operation();
    } catch (cause) {
      if (cause instanceof WorkspaceLockError)
        return err(
          cause.stage === 'wait' ? 'TRANSACTION_CONFLICT' : 'RECOVERY_REQUIRED',
          cause.message,
          [],
          {
            hint: 'Use deckuse status --read-only to inspect workspace and lock state before retrying.',
            details: { stage: `lock-${cause.stage}`, path: cause.path, retryable: false },
          },
        );
      const message = cause instanceof Error ? cause.message : 'Unknown adapter error';
      return { ok: false, error: { code: 'INTERNAL_ERROR', message, cause }, diagnostics: [] };
    }
  }
}

export const execute = (executor: Executor, command: Command): Promise<Result<unknown>> =>
  executor.execute(command);
export const inspect = (
  executor: Executor,
  workspaceId: string,
  options: Partial<
    Omit<Extract<Command, { type: 'inspect' }>, 'type' | 'version' | 'workspaceId'>
  > = {},
) => executor.execute({ version: '2.0', type: 'inspect', workspaceId, ...options });
export const getText = (
  executor: Executor,
  workspaceId: string,
  ref: Extract<Command, { type: 'getText' }>['ref'],
) => executor.execute({ version: '2.0', type: 'getText', workspaceId, ref });
export const setText = (
  executor: Executor,
  workspaceId: string,
  transactionId: string,
  ref: NonNullable<Extract<Command, { type: 'setText' }>['ref']>,
  text: string,
) => executor.execute({ version: '2.0', type: 'setText', workspaceId, transactionId, ref, text });
