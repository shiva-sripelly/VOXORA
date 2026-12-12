import axios from "axios";
import type { AxiosAdapter, AxiosRequestConfig } from "axios";
import { cancelledRequest, normalizeApiError } from "./errors";

export const API_PREFIX = "/api";
export const API_TIMEOUT_MS = 15_000;

type Request<TBody> = Pick<
  AxiosRequestConfig<TBody>,
  "method" | "data" | "params" | "signal" | "timeout" | "onUploadProgress"
> & {
  signal?: AbortSignal;
};

export type ApiClient = {
  request<TResponse, TBody = never>(
    path: `/${string}`,
    options?: Request<TBody>,
  ): Promise<TResponse>;
};

type Credentials = {
  token: string;
  signal: AbortSignal;
  expiresAt: number;
  onExpired: () => void;
  onUnauthorized: () => void;
  renew?: () => Promise<boolean>;
};

export function createApiClient(
  credentials?: Credentials,
  adapter?: AxiosAdapter,
): ApiClient {
  const transport = axios.create({
    baseURL: API_PREFIX,
    timeout: API_TIMEOUT_MS,
    allowAbsoluteUrls: false,
    adapter,
  });

  return {
    async request<TResponse, TBody>(
      path: `/${string}`,
      options: Request<TBody> = {},
    ) {
      const normalizedPath = new URL(path, "https://voxora.invalid");
      if (
        !path.startsWith("/") ||
        path.startsWith("//") ||
        normalizedPath.origin !== "https://voxora.invalid" ||
        path !== normalizedPath.pathname ||
        /[%\\\\]/.test(path)
      ) {
        throw new TypeError("Expected a relative API endpoint path.");
      }

      const signals = [credentials?.signal, options.signal].filter(
        (item) => item !== undefined,
      );
      const signal = signals.length ? AbortSignal.any(signals) : undefined;
      const safeRead = ["GET", "HEAD"].includes(
        (options.method ?? "GET").toUpperCase(),
      );
      const sessionUnavailable = () => {
        if (credentials && Date.now() >= credentials.expiresAt)
          credentials.onExpired();
        return signal?.aborted;
      };
      const send = async () => {
        if (sessionUnavailable()) throw cancelledRequest();
        const sessionRequest = [
          "/auth/login",
          "/auth/register",
          "/auth/refresh",
          "/auth/logout",
          "/admin/auth/login",
          "/admin/auth/refresh",
          "/admin/auth/logout",
        ].includes(path);
        const response = await transport.request<TResponse>({
          ...options,
          url: path,
          signal,
          headers: {
            ...(credentials
              ? { Authorization: `Bearer ${credentials.token}` }
              : {}),
            ...(sessionRequest ? { "X-Voxora-Session": "1" } : {}),
          },
        });
        if (sessionUnavailable()) throw cancelledRequest();
        return response.data;
      };
      try {
        if (
          credentials?.renew &&
          Date.now() >= credentials.expiresAt &&
          !(await credentials.renew())
        )
          throw cancelledRequest();
        return await send();
      } catch (error) {
        if (signal?.aborted) throw cancelledRequest();
        const normalized = normalizeApiError(error);
        if (normalized.status === 401) {
          if (credentials?.renew && (await credentials.renew())) {
            if (safeRead) {
              try {
                return await send();
              } catch (retryError) {
                const retry = normalizeApiError(retryError);
                if (retry.status === 401) credentials.onUnauthorized();
                throw retry;
              }
            }
          } else {
            credentials?.onUnauthorized();
          }
        }
        throw normalized;
      }
    },
  };
}
