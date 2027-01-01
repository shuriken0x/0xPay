---
trigger: model_decision
description: Client-side data fetching, TanStack Query caching, WebSocket cache updates, and loading vs empty state rules for apps/web and libs/client.
---

# Frontend Data Fetching & Caching

- Fetch client-side API data through TanStack Query (`useQuery`, `useInfiniteQuery`, `useMutation`) so responses are cached across route transitions and deduplicated. Avoid manual `useEffect` + `useState` fetching for server state.
- For real-time / WebSocket-backed data (such as support chat):
  - Keep a long `staleTime` (e.g. `Infinity`) with `refetchOnMount: false` and `refetchOnWindowFocus: false` so navigating back renders cached data immediately without redundant HTTP requests.
  - Apply live WebSocket events and local mutations directly to the cache via `queryClient.setQueryData(...)`.
  - Heal missed events after network drops by enabling `refetchOnReconnect: true` and calling `queryClient.invalidateQueries(...)` on socket reconnect (or when mounting while the socket is disconnected).
- Always distinguish initial loading (`isPending` with no cached data) from an actual empty dataset: render a loader/skeleton while `isPending` and never flash an empty state before the first fetch completes.
