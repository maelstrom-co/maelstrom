import { createMaelstrom } from '@maelstrom-co/react';
import { devtools } from '@maelstrom-co/react-devtools/production';
import { maelstromRealtime } from '@maelstrom-co/react-realtime';

import { createDemoTelemetry } from '../lib/demo-telemetry';
import { diagnosticCapture } from '../lib/diagnostic-capture';
import { createAdapter } from '../lib/voice-adapter';
import { voiceProviderStore } from '../lib/voice-provider';
import { sendShopInput } from './send-shop-input';
import { cartEntry } from './vessels/cart.vessel';
import { catalogEntry } from './vessels/catalog.vessel';
import { checkoutEntry } from './vessels/checkout.vessel';
import { ordersEntry } from './vessels/orders.vessel';
import { SHOP_VOICE_PROVIDERS, shopVoiceProvider } from './voice-providers';

const shopTelemetry = createDemoTelemetry();
if (import.meta.hot) import.meta.hot.dispose(() => shopTelemetry.dispose());

// A separate instance rather than a filter on the home `m`: the Provider sends
// its factory's whole vessel list as the Engine catalog on every chart
// request, so this keeps day-planner vessels out of the shop prompt.
// No `opening`: the greeting TTS route only speaks the home greeting.
export const shopM = createMaelstrom({
  vessels: [ordersEntry, catalogEntry, cartEntry, checkoutEntry] as const,
})
  .with(
    maelstromRealtime({
      providers: SHOP_VOICE_PROVIDERS,
      initialProvider: () =>
        shopVoiceProvider(voiceProviderStore.state.provider),
      createAdapter: ({ provider, sessionId }) =>
        createAdapter(provider, sessionId),
      sendAgentMessage: (orchestrator, text) =>
        sendShopInput(
          orchestrator.sendMessage.bind(orchestrator),
          text,
          'voice',
        ),
    }),
  )
  .with(shopTelemetry.extension)
  .with((context) => ({
    useShopOrchestrator: () => context.useMaelstromContext().orchestrator,
  }))
  .with(
    devtools({
      capture: diagnosticCapture,
      telemetry: shopTelemetry.telemetry,
    }),
  );
