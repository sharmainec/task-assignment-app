import { useOutletContext } from "react-router";

export type Announce = (message: string) => void;

export function useAnnounce(): Announce {
  return useOutletContext<Announce>();
}
