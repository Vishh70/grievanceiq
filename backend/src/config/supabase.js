const { createClient } = require('@supabase/supabase-js');

function cleanEnvValue(val) {
  return (val || '').replace(/[\s"]/g, '');
}

/**
 * Resolves Supabase URL and key from environment variables.
 * SECURITY: In production, strictly requires a privileged key
 * (SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY) and refuses
 * to fall back to SUPABASE_ANON_KEY.
 */
function resolveSupabaseConfig(env = process.env) {
  const supabaseUrl = cleanEnvValue(env.SUPABASE_URL);
  const privilegedKey = cleanEnvValue(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY);
  const nonPrivilegedKey = cleanEnvValue(env.SUPABASE_KEY || env.SUPABASE_ANON_KEY);
  const isProduction = env.NODE_ENV === 'production';

  if (!supabaseUrl) {
    if (isProduction) {
      throw new Error('CRITICAL: SUPABASE_URL is missing in production environment.');
    }
    return {
      supabaseUrl: 'https://placeholder.supabase.co',
      supabaseKey: 'placeholder-key',
      isPrivileged: false,
      isPlaceholder: true,
    };
  }

  if (isProduction) {
    if (!privilegedKey) {
      throw new Error(
        'CRITICAL: SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) is required in production. Refusing SUPABASE_ANON_KEY fallback.'
      );
    }
    return {
      supabaseUrl,
      supabaseKey: privilegedKey,
      isPrivileged: true,
      isPlaceholder: false,
    };
  }

  const effectiveKey = privilegedKey || nonPrivilegedKey;
  if (!effectiveKey) {
    return {
      supabaseUrl: 'https://placeholder.supabase.co',
      supabaseKey: 'placeholder-key',
      isPrivileged: false,
      isPlaceholder: true,
    };
  }

  return {
    supabaseUrl,
    supabaseKey: effectiveKey,
    isPrivileged: Boolean(privilegedKey),
    isPlaceholder: false,
  };
}

let resolvedConfig;
try {
  resolvedConfig = resolveSupabaseConfig(process.env);
  if (resolvedConfig.isPlaceholder) {
    console.warn('[WARN] Supabase URL or Key is missing. Using placeholder for local dev/tests.');
  }
} catch (err) {
  console.error(`❌ ${err.message}`);
  process.exit(1);
}

const supabase = createClient(resolvedConfig.supabaseUrl, resolvedConfig.supabaseKey);
supabase.resolveSupabaseConfig = resolveSupabaseConfig;

module.exports = supabase;
