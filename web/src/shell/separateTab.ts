import { isNativeAndroid } from '../native/bridge'

// This only controls links that promise to leave the current document open.
// Older Android WebViews can have no bridge but still replace their main page.
export function showSeparateTabLink() {
	return !isNativeAndroid() && !/\([^)]*\bAndroid\b[^)]*;\s*wv\s*\)/.test(navigator.userAgent)
}
