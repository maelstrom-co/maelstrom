import { narrationDigest } from './blog-narration';

const reflective = '[thoughtfully, measured pace]';
const steadyNarrationDelivery = '[conversationally]';
const brisk = '[briskly]';

type NarrationDelivery =
  | typeof reflective
  | typeof steadyNarrationDelivery
  | typeof brisk;

const articles = [
  {
    title: 'Maelstrom: The interface framework for the age of AI',
    cues: [
      ['That gap was the spark behind Maelstrom.', steadyNarrationDelivery],
      [
        'The model uses these definitions to choose and arrange Vessels,',
        brisk,
      ],
      ['Does bringing the components together actually help?', reflective],
    ],
  },
  {
    title: 'Maelstrom is now open source',
    cues: [
      [
        'With Maelstrom, you build the components and decide what they can do.',
        steadyNarrationDelivery,
      ],
      ['Our Maelstrom skills give your coding agent guidance', brisk],
      ['Build with us', reflective],
    ],
  },
] as const;

export function narrationDirectionPolicyHash() {
  return narrationDigest(JSON.stringify({ articles, reflective }));
}

export function narrationDirection(text: string) {
  const article = articles.find(
    ({ title }) =>
      text.startsWith(`${title} `) || text.startsWith(`${title}\n`),
  );
  if (!article) return [];

  const passages: { offset: number; delivery: NarrationDelivery }[] = [
    { offset: 0, delivery: reflective },
  ];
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
