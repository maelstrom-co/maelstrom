import { narrationDigest } from './blog-narration';

const conversational = '[conversationally]';
const clear = '[explaining clearly]';
const curious = '[curious]';
const warm = '[warmly]';

const articles = [
  {
    title: 'What is Maelstrom, and when would you use it?',
    cues: [
      ['An engineer investigating an outage', conversational],
      ['The Chart is the area of the app', clear],
      ['Sketch the screen they need for it.', warm],
    ],
  },
  {
    title: 'Maelstrom: The interface framework for the age of AI',
    cues: [
      ['That gap was the spark behind Maelstrom.', conversational],
      [
        'The model uses these definitions to choose and arrange Vessels,',
        clear,
      ],
      ['Does bringing the components together actually help?', curious],
    ],
  },
  {
    title: 'Maelstrom is now open source',
    cues: [
      [
        'With Maelstrom, you build the components and decide what they can do.',
        conversational,
      ],
      ['Our Maelstrom skills give your coding agent guidance', clear],
      ['Build with us', warm],
    ],
  },
] as const;

export function narrationDirectionPolicyHash() {
  return narrationDigest(JSON.stringify(articles));
}

export function narrationDirection(text: string) {
  const article = articles.find(
    ({ title }) =>
      text.startsWith(`${title} `) || text.startsWith(`${title}\n`),
  );
  if (!article) return [];

  const passages: {
    offset: number;
    delivery: (typeof articles)[number]['cues'][number][1];
  }[] = [];
  let previousOffset = 0;
  for (const [anchor, delivery] of article.cues) {
    const offset = text.indexOf(anchor, article.title.length);
    if (
      offset <= previousOffset ||
      text.indexOf(anchor, offset + anchor.length) !== -1 ||
      !/[.!?][”’"')\]]*\s+$/u.test(text.slice(0, offset))
    )
      continue;
    previousOffset = offset;
    if (passages.at(-1)?.delivery !== delivery)
      passages.push({ offset, delivery });
  }
  return passages;
}

export function narrationDeliveryVoice(baseVoice: string, text: string) {
  const direction = narrationDirection(text);
  return direction.length
    ? narrationDigest(JSON.stringify({ baseVoice, direction }))
    : baseVoice;
}
