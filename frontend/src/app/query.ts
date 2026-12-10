import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/services/api/errors";

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) =>
          failureCount === 0 &&
          error instanceof ApiError &&
          (error.code === "network" ||
            error.code === "timeout" ||
            [502, 503, 504].includes(error.status ?? 0)),
      },
      mutations: { retry: false },
    },
  });
}
