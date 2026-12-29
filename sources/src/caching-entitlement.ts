/**
 * Whether this job may use Enhanced Caching. Always true until entitlement is checked.
 *
 * This answers a boolean rather than a `CacheProvider`, so that this module never needs to import `configuration.ts`,
 * which imports this one.
 */
export function isEnhancedCachingEntitled(): boolean {
    return true
}
