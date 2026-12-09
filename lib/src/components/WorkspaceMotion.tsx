import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { createWorkspaceMotion } from './workspace-motion';
import { WorkspaceVisibleContext } from './wall/wall-context';

/** A stable grid cell; only its presentation transforms during workspace travel.
 *  `shown`: the Workspace is on screen, which drives its expand and fade and
 *  whether it takes pointer input. `column`: its grid column, which only CSS
 *  moves, never the DOM. `onPress`: a pointer press anywhere inside it. */
export function WorkspaceMotion({ id, shown, column = '1', onPress, children }: {
  id: string;
  shown: boolean;
  column?: string;
  onPress?: () => void;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState(shown);
  const element = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof createWorkspaceMotion> | null>(null);
  useLayoutEffect(() => {
    motion.current = createWorkspaceMotion(element.current!, id, setVisible);
    return () => { motion.current?.dispose(); motion.current = null; };
  }, [id]);
  useLayoutEffect(() => {
    if (shown) motion.current?.expand();
    else motion.current?.fade();
  }, [shown, id]);
  // `shown` covers the render before the layout effect reports visibility.
  const painted = shown || visible;
  return (
    <div
      ref={element}
      data-workspace-wall={id}
      data-workspace-shown={shown ? 'true' : 'false'}
      inert={!shown}
      className={clsx('row-start-1 flex min-h-0 min-w-0 flex-col', shown ? 'z-10' : 'pointer-events-none', !painted && 'invisible')}
      style={{ gridColumn: column }}
      onPointerDownCapture={onPress}
    >
      <WorkspaceVisibleContext.Provider value={painted}>{children}</WorkspaceVisibleContext.Provider>
    </div>
  );
}
