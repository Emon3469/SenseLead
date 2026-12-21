---
title: Qualification Signals and Language Heuristics
category: signals
tags: signals, budget, timeline, authority, intent, disqualification
---
# Qualification Signals — Language Heuristics

This document lists the concrete phrases that reliably distinguish lead intent.
The scoring model should look for these patterns in the free-text message and in
the enriched firmographics.

## Budget signals (strongest positive)

Phrases: "budget approved", "budget allocated", "approved spend", "signed off",
"purchase order", "PO number", "contract value", "we're paying", "spend",
"cost per seat", "pricing tiers", "invoice", "procurement process",
"vendor portal", "budget cycle", "fiscal year", "budget approved for".

Firmographic corroboration: employee count in the 200-2,000 band, a company
using Salesforce, a named procurement or finance contact.

## Timeline signals

Phrases: "this week", "this month", "this quarter", "Q1", "Q2", "Q3", "Q4",
"urgent", "asap", "immediately", "deadline", "launching", "go-live",
"migration", "renewal", "contract ends", "by the end of the month",
"next month", "next quarter".

Firmographic corroboration: a hiring surge, a recent funding round, a product
launch, a migration project, a compliance deadline.

## Authority signals

Titles: Founder, Co-Founder, CEO, CTO, COO, CFO, CMO, CRO, VP Sales, VP
Marketing, VP Revenue, VP Growth, Head of Revenue, Head of Sales, Head of
Marketing, Director of Sales, Director of Operations, Director of IT,
General Manager, Partner, Principal.

Weaker titles: Marketing Manager, Sales Manager, Team Lead, Senior Engineer,
Analyst, Consultant, Coordinator, Assistant.

Strong title plus explicit budget language is the single most reliable Hot
combination in inbound B2B data.

## Need signals

Phrases: "our team is drowning in leads", "we can't keep up", "manually",
"missed follow-ups", "inconsistent", "too slow", "we need to prioritise",
"which leads to contact first", "triage", "qualify", "route to the right rep",
"score our leads", "enrich our leads", "improve conversion".

Explicit requests for the product category: "lead scoring", "lead enrichment",
"lead routing", "qualification workflow", "AI triage for inbound".

## Disqualifying signals

Phrases: "just curious", "just asking", "just exploring", "general question",
"how does this work", "can you explain", "unsubscribe", "remove me",
"newsletter", "blog post", "webinar recording", "research paper", "student",
"thesis", "homework", "school project", "not buying anything right now",
"no budget", "not until next year", "budget is frozen", "just comparing for
now", "please delete my data".

Personal email domains combined with no company context: gmail.com, yahoo.com,
hotmail.com, outlook.com, proton.me, icloud.com, mail.ru, gmx.de.

## Interaction style

A useful rule: the more specific and operational the request, the warmer the
lead. "We need pricing for 40 seats" is warmer than "Could you tell me about
your pricing?" — the first states scale, the second states nothing. Count the
number of concrete nouns in the message: company, team size, seat count,
integration name, deadline, tool name.

## Multi-signal combination

One signal alone is rarely decisive. Rank the evidence as follows:

1. Budget + timeline + authority together -> Hot with high confidence.
2. Two of the three -> Hot with moderate confidence, or Warm with high confidence.
3. One of the three, plus a strong need signal -> Warm.
4. Need only, no urgency -> Warm with low-to-moderate confidence.
5. Nothing positive, or any disqualifying signal -> Cold.
