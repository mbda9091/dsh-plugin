/** Raw logs stay local; reports and CI console must not expose launch tokens. */
export function redactLaunchTokens(text: string): string {
  return text.replace(/([?&](?:token|access_token|auth|key)=)[^\s&#"']+/gi, '$1[redacted]')
    .replace(/(Bearer\s+)[\w.+/=-]+/gi, '$1[redacted]')
    .replace(/((?:_authToken|password|secret|token)\s*[=:]\s*)[^\s,;"']+/gi, '$1[redacted]')
}

