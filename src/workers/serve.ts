import { UserError } from '../errors';
import type { Progress } from '../types';

type Handler = (payload: never, progress: Progress) => Promise<unknown>;

export function serve(handlers: Record<string, Handler>, fallback: string): void {
  self.onmessage = async ({ data }) => {
    const { id, type, payload } = data;
    const progress: Progress = (label, ratio) => self.postMessage({ id, type: 'progress', label, ratio });
    try {
      const result = await handlers[type](payload as never, progress);
      self.postMessage({ id, type: 'result', data: result });
    } catch (error) {
      console.error(error);
      const message =
        error instanceof UserError
          ? error.message
          : /memory|allocat/i.test(String(error))
            ? 'Não há memória suficiente neste computador. Feche outros separadores e programas e tente novamente.'
            : /fetch|network/i.test(String(error))
              ? 'Não foi possível descarregar um componente. Verifique a ligação à Internet e tente novamente.'
              : fallback;
      self.postMessage({ id, type: 'error', message });
    }
  };
}

export const threads = () =>
  self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
