import { useState } from 'react';
import { createRoot } from 'react-dom/client';

import type { GoalOutcome } from '../src/browser/goal-runner';
import { VoicePanel } from '../src/browser/voice-panel';

function Fixture() {
  const [message, setMessage] = useState('');
  return (
    <>
      <VoicePanel
        disabled={false}
        request={(path, body, signal) =>
          fetch(path, { method: 'POST', body: JSON.stringify(body), signal })
        }
        run={async (goal) => {
          const response = await fetch('/fixture-voice-goal', {
            method: 'POST',
            body: goal,
          });
          const outcome = (await response.json()) as GoalOutcome;
          setMessage(outcome.message);
          return outcome;
        }}
      />
      <output>{message}</output>
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Voice fixture requires a root element.');
createRoot(root).render(<Fixture />);
