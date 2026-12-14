import { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, type SessionHeader, type SessionId, type SessionLogOffset } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService, type SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

/** Real array-backed RC session data; never opens a persistent session. */
export class MemorySessionData extends SessionDataService {
  protected async createData(header: SessionHeader, options: SessionDataCreateOptions) {
    options.signal?.throwIfAborted()
    return new ArraySessionData(checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'), this)
  }

  async open(): Promise<never> { throw new Error('Memory fixture cannot open stored sessions') }
}

export function detachedSession(id: SessionId, header?: SessionHeader, inherited?: SessionLogOffset): Session {
  const data = new ArraySessionData(checkSessionLog(id, header, [], inherited, 'snapshot'), new MemorySessionData(new Context()))
  return Session.fromData(data, { mode: 'create' })
}
