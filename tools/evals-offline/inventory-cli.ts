import {
  buildLegacyAccounting,
  loadLegacyObligations,
} from '@maelstrom-co/evals/core/legacy-obligations';
import {
  jsonBackedScenarioIds,
  scenarios,
} from '@maelstrom-co/evals/core/scenarios';

import { loadOfflineCases } from './cases.js';
import { buildInventoryReport } from './inventory.js';

const cases = loadOfflineCases();

console.log(
  JSON.stringify(
    {
      ...buildInventoryReport(scenarios, cases, jsonBackedScenarioIds),
      legacy: buildLegacyAccounting(cases, loadLegacyObligations()),
    },
    null,
    2,
  ),
);
