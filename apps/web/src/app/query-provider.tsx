"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // Never queue a private write for a later session. Try immediately
          // and let the person who initiated it decide whether to retry.
          mutations: {
            networkMode: "always",
            retry: false,
          },
          queries: {
            refetchOnWindowFocus: false,
            retry: false,
            staleTime: 60_000,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
