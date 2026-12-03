import * as Surface from '../execution/Surface.ts';

/** A many-slot surface for generic tests, as an app's windows would be. */
export const Windows = Surface.define('window');

/** An exclusive surface for generic tests, as an app's router page would be. */
export const Pages = Surface.define('page', { exclusive: true });
