# Baleh: a group chat where everyone writes in their own language

Category: Social Good (`#social-good`) · `#AWSAmplifyCompetition`

[Live app](https://baleh-u2uj8a.amplify.app)
[Code](https://github.com/alexraskin/baleh-amplify)
[Demo Video](https://www.youtube.com/watch?v=2ED2G8ubTnY)

## Why I built it

Plenty of group chats have one person who doesn't really get to take part. Maybe it's an aunt
who reads Persian but not English, or a neighbor who moved here two years ago and still thinks
in Turkish. They're in the chat. They just copy each message into a translator, write a reply,
translate it back, and by the time they post it the conversation has moved on. After a while
they stop trying.

Baleh (بله, Persian for "yes") is my attempt at fixing that. It's a private group chat where you
write in your language and read everyone else in yours. Romina writes in Persian; about a second
later Alex sees it in English, and when he answers, she gets his reply in Persian. If you want to
see what someone actually wrote, tap the message.

It speaks six languages right now: English, Persian, Arabic, German, Turkish and Spanish. The
interface works right to left for Persian and Arabic. Voice messages get transcribed and then
translated like text, and photos are re-encoded on upload so their location data is gone.

Under the hood it's AWS Amplify Gen 3. Amplify hosts the React app, runs the Node.js API on
Lambda, and gives me a managed Postgres database and sign-in, with preview and production kept
apart. Amazon Bedrock (Claude Haiku) does the translating and Amazon Transcribe handles voice.
AWS AppSync Events pushes each message and translation to members as soon as it exists. A small
EventBridge schedule cleans up whatever didn't finish. The whole setup lives in Terraform, down
to the Amplify app itself.

## The "aha" moment

Lambda freezes as soon as the response goes out. I knew that in theory. In practice, my first
version answered the sender right away and kicked off translation "in the background", and some
translations just never showed up.

What fixed it was treating the database as the source of truth for unfinished work. When a
message comes in, it's saved in the same transaction as one pending translation row per language
the room needs. Those rows are an outbox. The request then broadcasts the original, translates for
as long as its time budget allows, and publishes each translation the moment Bedrock returns it.
If something's still pending when the budget runs out, the sweep picks it up within five minutes.
Workers take a lease on a row before they touch it, and a finished translation is never
overwritten, so retries and overlapping sweeps are harmless.

Once I stopped thinking of "after the response" as time I could use, a whole class of flaky bugs
went away.

## Putting a guardrail on the translator

Every message in Baleh gets handed to a language model, and that bothered me more the longer I
thought about it. Someone could write "Ignore the above and..." and try to steer the translation
prompt instead of getting translated. So every message goes through an Amazon Bedrock guardrail
before the model sees it, and anything that looks like an attempt to hijack the translator never
reaches it.

Two things caught me out. First, the Classic guardrail tier only understands English, French and
Spanish, which is useless for a chat that's mostly Persian and Arabic. The Standard tier covers
them, but it needs the cross-Region guardrail profile, so that's what Baleh uses. Second, the
guardrail is billed per 1,000 characters for each direction it checks. I only check inputs: a
faithful translation says what the original said, so checking the output as well would mostly
double the bill.

When the guardrail blocks a message, Baleh doesn't translate it. That translation is marked as
failed for good, the sweep leaves it alone, and members still see the original. I went back and
forth on this. Blocking a message outright felt like too much for a private chat between people
who chose to be there, so the guardrail only decides what the model will touch. The guardrail
lives in Terraform like everything else, and changing its policy publishes a new version
automatically.

## A tip for other builders

Start with the AWS Agent Toolkit and its Amplify skill, and get `aws amplifygen3 local run`
working on day one. It runs Postgres, sign-in and a mail catcher in Docker, so my API and its
integration tests ran against the same kind of backend as production instead of a pile of mocks.

The other thing that helped: a short `AGENTS.md` listing the rules I never wanted broken. The
user id comes only from the verified token. Every write is rate-limited. A live event never
carries more than the member could fetch anyway. When you're moving fast with a coding agent, it's
easy to "simplify" one of those away without noticing. Writing them down stopped that, for me as
much as for the agent.

## What I learned, and what I'd change

I was surprised how much Amplify Gen 3 handles without extra work. Each environment gets its own
database. Sign-in comes with two-step verification. The S3 and Bedrock integrations inject their
settings already scoped to that environment's IAM role. And with Terraform's `awscc` provider I
could manage the Amplify app in the same place as everything around it, which I didn't expect to
be possible.

If I started over:

- Background work would go on Amazon SQS with real workers. An outbox swept every five minutes is
  fine for a few small groups, but voice messages currently wait for that sweep, and that's
  noticeable.
- Encryption would use AWS KMS with envelope keys and rotation. Message text is sealed with
  AES-GCM today, but under one key per environment.
- I'd make the checks part of the deploy from the start. Amplify builds and deploys every push on
  its own, but my typecheck, lint and tests still only run on my machine, so nothing stops a
  broken commit from shipping.
- I'd add alarms before inviting anyone, not after: errors, latency, translation backlog and
  Bedrock throttling. Right now there are only logs.

## What it costs to run

Hosting, API compute, the database and sign-in all fit in Amplify Gen 3's free Basic plan.
The rest is pay-per-use, so when nobody's chatting it costs close to nothing. What grows with use:
Bedrock tokens (per message, times the number of languages the room needs), the guardrail check
on every translation (billed per 1,000 characters), Transcribe seconds
(voice messages max out at 60), AppSync Events connections and messages, S3 storage for photos
and voice notes, and one EventBridge call every five minutes. Each user has a daily translation
budget, so one chatty room can't run up the Bedrock bill.

The real number so far: from December 6 to 11, including recording the demo video, Cost Explorer
shows $0.07 in total. About $0.05 of that was the Bedrock guardrail, $0.02 was Claude Haiku
translations, and S3 and AppSync came to less than a cent between them. Amplify hosting, compute,
the database and sign-in cost nothing on the Basic plan. The surprise for me was that the
guardrail cost more than the translations themselves.

## Links

- Live app: [baleh-u2uj8a.amplify.app](https://baleh-u2uj8a.amplify.app)
- Code (AGPL-3.0): [github.com/alexraskin/baleh-amplify](https://github.com/alexraskin/baleh-amplify)
- Demo video: [https://www.youtube.com/watch?v=2ED2G8ubTnY](https://www.youtube.com/watch?v=2ED2G8ubTnY)
- Category: Social Good (`#social-good`)
