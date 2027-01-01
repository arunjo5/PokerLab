import { useEffect, useState } from 'react';

// Counts down while a request waits for the rate limit.
export function SaveWait({ resumeAt, action = 'Saving resumes' }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((resumeAt - now) / 1000);
  return <span aria-live="off">{seconds > 0 ? action + ' automatically in ' + seconds + 's.' : 'Resuming…'}</span>;
}
