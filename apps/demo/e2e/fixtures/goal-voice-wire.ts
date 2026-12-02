export interface GoalVoiceWire {
  ready: number;
  calls: { generation: number; id: string; output: string }[];
  emit(intent: string, id: string, generation?: number): void;
}

export const voiceAnswer = {
  session: { id: 'live_fixture' },
  transport: { type: 'webrtc' as const, sdp: 'v=0\r\no=answer' },
};

// Runs in Chromium. Only the media and provider wire are replaced.
export function installGoalVoiceWire() {
  const channels: Channel[] = [];
  const wire: GoalVoiceWire = {
    ready: 0,
    calls: [],
    emit(intent, id, generation = wire.ready) {
      const channel = channels[generation - 1];
      if (!channel) throw new Error('Voice channel is not ready.');
      const delegation = `delegation_${id}`;
      const responseId = `response_${id}`;
      channel.event('session.delegation.created', {
        offset_ms: 0,
        delegation: {
          type: 'delegation',
          target: 'responses',
          id: delegation,
          response_id: responseId,
        },
      });
      const nested = (type: string, fields: object) =>
        channel.event('response.event', {
          delegation_id: delegation,
          event: { type, sequence_number: 1, ...fields },
        });
      nested('response.created', {
        response: { id: responseId, status: 'in_progress', output: [] },
      });
      nested('response.output_item.done', {
        output_index: 0,
        item: {
          type: 'function_call',
          id: `item_${id}`,
          call_id: id,
          name: 'submit_intent',
          arguments: JSON.stringify({ intent }),
          status: 'completed',
        },
      });
      nested('response.completed', {
        response: { id: responseId, status: 'completed', output: [] },
      });
    },
  };
  class Channel extends EventTarget {
    readyState = 'open';
    event(type: string, fields: object) {
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            type,
            event_id: crypto.randomUUID(),
            ...fields,
          }),
        }),
      );
    }
    send(raw: string) {
      const message = JSON.parse(raw);
      if (
        message.type === 'response.item.create' &&
        message.item.type === 'function_call_output'
      )
        wire.calls.push({
          generation: channels.indexOf(this) + 1,
          id: message.item.call_id,
          output: message.item.output,
        });
      if (message.type === 'session.close')
        queueMicrotask(() =>
          this.event('session.closed', {
            session: { id: 'live_fixture' },
            reason: 'client',
            usage: { seconds: 0 },
          }),
        );
    }
    close() {
      this.readyState = 'closed';
    }
  }
  class Peer extends EventTarget {
    private readonly channel = new Channel();
    get iceGatheringState() {
      return 'complete';
    }
    get connectionState() {
      return 'connected';
    }
    get localDescription() {
      return { sdp: 'v=0\r\no=offer' };
    }
    createDataChannel() {
      return this.channel;
    }
    async createOffer() {
      return { type: 'offer', sdp: this.localDescription.sdp };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {
      channels.push(this.channel);
      wire.ready = channels.length;
      this.channel.event('session.started', {
        session: { id: 'live_fixture' },
      });
    }
    addTrack() {}
    close() {}
  }
  Object.defineProperty(window, 'RTCPeerConnection', { value: Peer });
  Object.defineProperty(window, '__goalVoiceWire', { value: wire });
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext();
    const stream = audio.createMediaStreamDestination().stream;
    for (const track of stream.getTracks()) {
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        void audio.close().catch(() => {});
      };
    }
    return stream;
  };
}

declare global {
  interface Window {
    __goalVoiceWire: GoalVoiceWire;
  }
}
