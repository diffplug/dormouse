import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { createWorkspaceMotion } from './workspace-motion';
import { WorkspaceVisibleContext } from './wall/wall-context';

/** A stable grid cell; only its presentation transforms during workspace travel.
 *  `shown`: the Workspace is on screen, which drives its expand and fade and
 *  whether it takes pointer input. `place`: its place in the grid, which only
 *  CSS moves, never the DOM. `onPress`: a pointer press anywhere inside it. */
export function WorkspaceMotion({ id, shown, place = { gridColumn: '1' }, inPlace = false, onPress, children }: {
  id: string;
  shown: boolean;
  place?: CSSProperties;
  /** Enter where it stands rather than from its tab (`createWorkspaceMotion`). */
  inPlace?: boolean;
  onPress?: () => void;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState(shown);
  const element = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof createWorkspaceMotion> | null>(null);
  const inPlaceRef = useRef(inPlace);
  inPlaceRef.current = inPlace;
  useLayoutEffect(() => {
    motion.current = createWorkspaceMotion(element.current!, id, setVisible, () => inPlaceRef.current);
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
      style={place}
      onPointerDownCapture={onPress}
    >
      <WorkspaceVisibleContext.Provider value={painted}>{children}</WorkspaceVisibleContext.Provider>
    </div>
  );
}
