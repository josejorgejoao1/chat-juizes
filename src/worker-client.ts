/**
 * Minimal request/response protocol over a Web Worker. Cancelling terminates the worker,
 * which reliably stops any model and frees its memory.
 */
import { CancelledError, UserError } from './errors';
import type { Progress } from './types';

export type WorkerReply =
  | { id: number; type: 'progress'; label: string; ratio?: number }
  | { id: number; type: 'result'; data: unknown }
  | { id: number; type: 'error'; message: string };

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
  progress?: Progress;
}

export class WorkerClient {
  private worker?: Worker;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(private create: () => Worker) {}

  call<T>(type: string, payload: object, progress?: Progress, transfer: Transferable[] = []): Promise<T> {
    const worker = (this.worker ??= this.start());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending['resolve'], reject, progress });
      worker.postMessage({ id, type, payload }, transfer);
    });
  }

  terminate(error: Error = new CancelledError()): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private start(): Worker {
    const worker = this.create();
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      const request = this.pending.get(data.id);
      if (!request) return;
      if (data.type === 'progress') return request.progress?.(data.label, data.ratio);
      this.pending.delete(data.id);
      if (data.type === 'result') request.resolve(data.data as never);
      else request.reject(new UserError(data.message));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      this.terminate(new UserError('O processamento local falhou (possivelmente por falta de memória). Tente novamente.'));
    };
    return worker;
  }
}
