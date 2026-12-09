/**
 * Surfaces: where places open, and which of them are on screen, for apps whose places live longer
 * than a component (windows, tabs, a drawer opened from code). Experimental: the API may change
 * between minor versions, with a migration.
 */
export {
  define as defineSurface,
  type Surface,
  type SurfaceEntry,
  type SurfaceKind,
  Surfaces,
} from './execution/Surface.ts';
export {
  Host,
  HostSlot,
  type Instances,
  makeInstances,
  type Placement,
  type Shown,
} from './place/hosts.tsx';
