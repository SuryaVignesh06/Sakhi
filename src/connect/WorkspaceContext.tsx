import { createContext, useContext, type ReactNode } from 'react';
import { useWorkspace, type WorkspaceApi } from './useWorkspace';

/**
 * One live workspace for the whole desktop shell.
 *
 * The Planner, the Calendar and anything else that shows tasks read the same
 * stream, so a task added in one is on the others (and on the phone) at once,
 * and the desktop holds one event stream rather than one per page.
 */
const Ctx = createContext<WorkspaceApi | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const ws = useWorkspace();
  return <Ctx.Provider value={ws}>{children}</Ctx.Provider>;
}

export function useSharedWorkspace(): WorkspaceApi | null {
  return useContext(Ctx);
}
