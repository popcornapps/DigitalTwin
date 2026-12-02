import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  setUnauthorizedHandler,
  fetchRunningBatches,
  acknowledgeAlert,
} from './api';

// Builds a minimal Response-like object good enough for the fetch helpers,
// which touch .ok, .status, .headers.get(), .json() and .text().
function mockResponse(opts: { ok: boolean; status: number; body?: unknown }): Response {
  const hasBody = opts.body !== undefined;
  return {
    ok: opts.ok,
    status: opts.status,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' && hasBody ? 'application/json' : null) },
    json: async () => {
      if (!hasBody) throw new Error('no body');
      return opts.body;
    },
    text: async () => (hasBody ? JSON.stringify(opts.body) : ''),
  } as unknown as Response;
}

describe('api fetch helpers', () => {
  beforeEach(() => {
    global.fetch = vi.fn();
    // Clear any handler a prior test registered so the 401 assertions start clean.
    setUnauthorizedHandler(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setUnauthorizedHandler(null);
  });

  describe('fetchJson (via fetchRunningBatches)', () => {
    it('resolves with the parsed JSON body on a 200', async () => {
      const data = [{ running_batch_id: 'RB-1' }];
      vi.mocked(global.fetch).mockResolvedValue(mockResponse({ ok: true, status: 200, body: data }));

      await expect(fetchRunningBatches()).resolves.toEqual(data);
    });

    it('rejects with ApiError on a non-ok 500 response', async () => {
      vi.mocked(global.fetch).mockResolvedValue(
        mockResponse({ ok: false, status: 500, body: { detail: 'kaboom' } }),
      );

      await expect(fetchRunningBatches()).rejects.toBeInstanceOf(ApiError);
      // Prefers the backend-supplied `detail` as the message.
      await expect(fetchRunningBatches()).rejects.toThrow('kaboom');
    });

    it('falls back to a generic message when the error body has no detail', async () => {
      vi.mocked(global.fetch).mockResolvedValue(mockResponse({ ok: false, status: 503 }));

      await expect(fetchRunningBatches()).rejects.toThrow('Request failed (503)');
    });

    it('calls the registered unauthorized handler on a 401, then rejects with ApiError', async () => {
      const onUnauthorized = vi.fn();
      setUnauthorizedHandler(onUnauthorized);
      vi.mocked(global.fetch).mockResolvedValue(mockResponse({ ok: false, status: 401, body: null }));

      await expect(fetchRunningBatches()).rejects.toBeInstanceOf(ApiError);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });

    it('surfaces a network-level fetch rejection as an ApiError', async () => {
      vi.mocked(global.fetch).mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(fetchRunningBatches()).rejects.toBeInstanceOf(ApiError);
      await expect(fetchRunningBatches()).rejects.toThrow(/Could not reach the prediction API/);
    });
  });

  describe('postJson (via acknowledgeAlert)', () => {
    it('issues a POST and returns the parsed body on success', async () => {
      const alert = { alert_id: 'A-1', status: 'Resolved' };
      vi.mocked(global.fetch).mockResolvedValue(mockResponse({ ok: true, status: 200, body: alert }));

      await expect(acknowledgeAlert('A-1')).resolves.toEqual(alert);

      const [, init] = vi.mocked(global.fetch).mock.calls[0];
      expect(init?.method).toBe('POST');
      expect(init?.credentials).toBe('include');
    });

    it('fires the unauthorized handler on a 401 from a POST as well', async () => {
      const onUnauthorized = vi.fn();
      setUnauthorizedHandler(onUnauthorized);
      vi.mocked(global.fetch).mockResolvedValue(mockResponse({ ok: false, status: 401, body: null }));

      await expect(acknowledgeAlert('A-1')).rejects.toBeInstanceOf(ApiError);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
  });
});
