// Sets <html data-theme> before the first paint, so a light-mode visitor never
// sees a dark flash. Render it inside <head> in the root layout, and put
// suppressHydrationWarning on <html> (the attribute is set before React loads).
//
// The choice made with ThemeToggle is kept in localStorage; without one the
// theme follows the system setting.

export const THEME_STORAGE_KEY = 'surf-theme';

// Only the storage read can throw (blocked storage); the system setting still applies then.
const SCRIPT = `(function(){var d=document.documentElement,s=null;try{s=localStorage.getItem('${THEME_STORAGE_KEY}');}catch(e){}d.dataset.theme=s==='light'||s==='dark'?s:(window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');})();`;

export function ThemeScript() {
  return <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
