import type { SessionState } from '../events';

/** Development-only, backend-authored and redacted; reuses the chat surface. */
export function ComputerUseDebugger({ session }: { session: SessionState }) {
  if (!import.meta.env.DEV || !session.computerUseTrace?.length) return null;
  return <details className="cv-computer-debug" style={{ fontSize: 12, margin: '12px 0', opacity: 0.8 }}>
    <summary>Computer Use debugger · {session.computerUse?.model}</summary>
    <div style={{ maxHeight: 240, overflow: 'auto' }}>
      <table><thead><tr><th>State</th><th>Action</th><th>Confidence</th><th>Result</th></tr></thead>
        <tbody>{session.computerUseTrace.map((event, index) => <tr key={`${event.timestamp}-${index}`}>
          <td>{event.payload.state}</td><td>{event.payload.actionType || event.payload.message}</td>
          <td>{event.payload.confidence === undefined ? '' : `${Math.round(event.payload.confidence * 100)}%`}</td>
          <td>{event.payload.verified === undefined ? '' : event.payload.verified ? 'Verified' : 'Unverified'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}
