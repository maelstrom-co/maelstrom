import { Database } from 'bun:sqlite';

import type { ClarifyingPlanner } from '@maelstrom-co/engine';
import { ok, TilingResponseSchema } from '@maelstrom-co/protocol';

import {
  applyRecordCommand,
  emptyRecords,
  type RecordCommand,
} from '../src/records';
import {
  SqlPlanStorage,
  type WorkspaceDatabase,
} from '../src/server/sql-plan-storage';
import {
  calendarVessel,
  journalVessel,
  labsVessel,
  mapVessel,
  tasksVessel,
  weatherVessel,
} from '../src/vessels/definitions';

export const vessels = [
  calendarVessel,
  journalVessel,
  tasksVessel,
  weatherVessel,
  labsVessel,
  mapVessel,
];
export const comparisonChart = {
  type: 'tiling' as const,
  ...TilingResponseSchema.parse({
    type: 'plan',
    rationale: 'Initial fixture chart',
    userMessage: 'Tasks',
    layout: {
      tree: ['ID:starting-tasks'],
      instances: [
        { instanceId: 'starting-tasks', vesselId: 'tasks', variant: 'list' },
      ],
    },
    executionPlan: [],
  }).layout,
};

export function openLedger(path = ':memory:') {
  const db = new Database(path);
  const driver: WorkspaceDatabase = {
    exec(query, ...params) {
      if (query.startsWith('CREATE TABLE')) {
        db.exec(query);
        return [];
      }
      return db.query(query).all(...params);
    },
    transaction: (body) => db.transaction(body)(),
  };
  try {
    return { db, driver, storage: new SqlPlanStorage(driver) };
  } catch (error) {
    try {
      db.close();
    } catch (cleanupError) {
      console.error(
        'Fixture ledger cleanup failed during initialization.',
        cleanupError,
      );
    }
    throw error;
  }
}

export function seedLedger(driver: WorkspaceDatabase) {
  const seeded = applyRecordCommand(emptyRecords(), {
    kind: 'journal.create',
    title: 'Existing entry',
    date: '2026-11-08',
  }).records;
  seeded.revision = 8;
  driver.exec(
    'INSERT INTO workspace_records (id, payload) VALUES (1, ?)',
    JSON.stringify(seeded),
  );
  return seeded;
}

export function journalPlan(
  request: Parameters<ClarifyingPlanner>[0]['request'],
  command: RecordCommand | null,
  view: boolean,
  viewVariant = 'list',
) {
  const layout =
    command || view
      ? {
          tree: ['ID:journal-main'],
          instances: [
            {
              instanceId: 'journal-main',
              vesselId: 'journal',
              variant:
                command?.kind === 'journal.create'
                  ? 'list'
                  : command
                    ? 'entry'
                    : viewVariant,
            },
          ],
        }
      : request.layout;
  const action =
    command?.kind === 'journal.create'
      ? {
          action: 'createEntry',
          paramsJson: JSON.stringify({
            title: command.title,
            date: command.date,
          }),
        }
      : command?.kind === 'journal.append'
        ? {
            action: 'writeContent',
            paramsJson: JSON.stringify({
              ...command.target,
              text: command.text,
            }),
          }
        : undefined;
  return ok(
    TilingResponseSchema.parse({
      type: 'plan',
      rationale: 'Journal workload fixture',
      userMessage: 'Review the Journal.',
      layout,
      executionPlan: action ? [{ instanceId: 'journal-main', ...action }] : [],
    }),
  );
}
