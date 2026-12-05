import { CalendarView } from '@maelstrom-co/demo-vessels/vessels/calendar.component';
import type { CalendarEventView } from '@maelstrom-co/demo-vessels/view-data';
import { ok } from '@maelstrom-co/protocol';
import type { TypedVesselProps } from '@maelstrom-co/react';

import { m } from '../lib/maelstrom';
import { failureResult, receiptResult } from '../lib/request-receipt';
import {
  calendarActions,
  getCalendarSnapshot,
  resolveCalendarEvent,
  useCalendarStore,
} from './calendar.store';
import type { calendarVessel } from './calendar.vessel';

// The native demo keeps its non-today week fixtures separate from mutable records.
const EVENTS: Record<string, CalendarEventView[]> = {
  Mon: [
    {
      id: 'Mon-Team standup',
      time: '9:00',
      title: 'Team standup',
      accent: 'brand',
    },
  ],
  Wed: [
    {
      id: 'Wed-Design review',
      time: '14:00',
      title: 'Design review',
      accent: 'brand-2',
    },
    {
      id: 'Wed-Sprint planning',
      time: '16:00',
      title: 'Sprint planning',
      accent: 'brand-3',
    },
  ],
  Thu: [
    {
      id: 'Thu-1:1 with lead',
      time: '10:00',
      title: '1:1 with lead',
      accent: 'brand',
    },
  ],
  Fri: [
    { id: 'Fri-Demo day', time: '15:00', title: 'Demo day', accent: 'brand-2' },
  ],
};

function noMatchMessage(title: string): string {
  const available = getCalendarSnapshot()
    .events.map((e) => `"${e.title}"`)
    .join(', ');
  return `No event matches "${title}". Available: ${available}`;
}

function eventNotFound(title: string) {
  return failureResult(`Couldn't find event "${title}"`, noMatchMessage(title));
}

function eventAmbiguous(title: string, message: string) {
  return failureResult(
    `Couldn't pick event "${title}": more than one event matches`,
    message,
  );
}

export default function CalendarComponent({
  instanceId,
  variantProps,
}: TypedVesselProps<typeof calendarVessel>) {
  const { events } = useCalendarStore();
  m.useActions('calendar', instanceId, {
    // The Chart owns view changes; these Actions have no separate data effect.
    showMonth: () => ok(undefined),
    showWeek: () => ok(undefined),
    showDay: () => ok(undefined),
    addEvent: async ({ title, time }) => {
      calendarActions.addEvent(title, time);
      const added = getCalendarSnapshot().events.at(-1);
      return receiptResult(
        `Added event "${added?.title ?? title}" at ${added?.time ?? time}`,
      );
    },
    removeEvent: async ({ title }) => {
      const match = resolveCalendarEvent(title);
      if (match.kind === 'ambiguous') {
        return eventAmbiguous(title, match.message);
      }
      if (
        match.kind !== 'found' ||
        !calendarActions.removeEvent(match.item.id)
      ) {
        return eventNotFound(title);
      }
      return receiptResult(`Removed event "${match.item.title}"`);
    },
    moveEvent: async ({ title, time }) => {
      const match = resolveCalendarEvent(title);
      if (match.kind === 'ambiguous') {
        return eventAmbiguous(title, match.message);
      }
      if (
        match.kind !== 'found' ||
        !calendarActions.moveEvent(match.item.id, time)
      ) {
        return eventNotFound(title);
      }
      const { item } = match;
      const moved = getCalendarSnapshot().events.find((e) => e.id === item.id);
      return receiptResult(`Moved "${item.title}" to ${moved?.time ?? time}`);
    },
  });

  return (
    <CalendarView
      variant={variantProps.variant}
      events={events}
      weekEvents={EVENTS}
    />
  );
}
