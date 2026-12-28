'use client';

import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';

/**
 * Shows the change at once and takes it back if the server refuses. The cached list is read
 * again afterwards, which also picks up what a partner changed meanwhile.
 */
export function useOptimisticMutation<TCache, TVariables, TData = unknown>(options: {
  queryKey: QueryKey;
  mutationFn: (variables: TVariables) => Promise<TData>;
  /** Pure: returns the cache as it will look once the server agrees. */
  apply: (cache: TCache, variables: TVariables) => TCache;
  silent?: boolean;
}) {
  const client = useQueryClient();
  const { queryKey, mutationFn, apply } = options;
  return useMutation({
    mutationKey: queryKey,
    mutationFn,
    meta: { silent: options.silent },
    onMutate: async (variables: TVariables) => {
      await client.cancelQueries({ queryKey });
      const previous = client.getQueryData<TCache>(queryKey);
      if (previous != null) client.setQueryData(queryKey, apply(previous, variables));
      return { previous, optimistic: client.getQueryData(queryKey) };
    },
    onError: (_error, _variables, context) => {
      // Access may have been refused while the write was pending.
      if (context?.previous != null && client.getQueryData(queryKey) === context.optimistic) {
        client.setQueryData(queryKey, context.previous);
      }
    },
    // Only the last of several running changes may read the list again.
    onSettled: () => {
      if (client.isMutating({ mutationKey: queryKey }) === 1) {
        return client.invalidateQueries({ queryKey });
      }
    },
  });
}
