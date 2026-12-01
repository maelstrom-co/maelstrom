import * as Cloudflare from '@alchemy.run/cloudflare';
import {
  PRODUCTION_RATE_LIMIT,
  PRODUCTION_RATE_LIMIT_RULES,
} from '@maelstrom-co/scripts/rate-limit-contract';
import { retain } from 'alchemy/RemovalPolicy';

export const ProductionRateLimit = (zone: Cloudflare.Zone.Zone) =>
  Cloudflare.Ruleset.Ruleset(PRODUCTION_RATE_LIMIT.logicalId, {
    zone,
    name: PRODUCTION_RATE_LIMIT.name,
    description: PRODUCTION_RATE_LIMIT.description,
    phase: PRODUCTION_RATE_LIMIT.phase,
    rules: PRODUCTION_RATE_LIMIT_RULES.map((rule) => ({
      ...rule,
      ratelimit: {
        ...rule.ratelimit,
        characteristics: [...rule.ratelimit.characteristics],
      },
    })),
  }).pipe(retain(true));
