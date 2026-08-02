import { QueryClient } from "@tanstack/react-query";

/**
 * Shared singleton so both the React tree (QueryClientProvider) and
 * non-React code (hover prefetchers) can warm the same cache.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 min — instant nav back to a page
      gcTime: 1000 * 60 * 15, // 15 min — keep cached data around
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});