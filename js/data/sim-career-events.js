// js/data/sim-career-events.js
// Backyard Aces Softball - Career Mode event cards
// Real (allegedly) moments from Mountainside Aces history.
//
// phase:
//   'between'   - fires after a game, before the next one
//   'ingame'    - interrupts a game at a specific moment (see trigger)
//   'pregame'   - captains only: comes up when you start a game, before attendance
//   'offseason' - fires between career seasons; step says where in the offseason
//                 (order lives in OFFSEASON_STEPS, js/domain/sim-career-draft.js):
//                 'aceys' -> 'events' -> 'preDraft' -> 'faDecision' -> draft
//
// Text can use {team} (your team), {accused} (team accused of tanking), {veggie} and
// {mascot} (the veggie storyline), {other} (another team in the league), {mascot}
// once you have one,
// {teammate} (a random teammate's name), {expansion} (the new team's name).
//
// variants: checked top to bottom, first whose `when` matches is used;
//   a variant with no `when` is the fallback.
// Storylines: events with chain: 'name' and chainStep: 1, 2, 3... play out in
//   order across a season (a couple of games apart). A choice with
//   effects.chain: 'next' moves the story on; 'end' ends it (it can start over
//   next season). The player doesn't know which choice keeps it going.
//   effects.setVar: { key: value } remembers a word for later text ({veggie}, {mascot}).
//
// outcomes: a choice can have a few outcomes instead of one result/effects;
//   one is picked at random (weight optional): [{ result, effects, weight? }]
//
// texts: instead of one text, a few to pick from at random. Each can list the
//   play kinds it fits (kinds: ['K'], etc.); the event only fires when one fits.
//
// effects (all optional):
//   points: n                          training points (+/-)
//   mood: n                            mood delta; mood runs -2..+2 and widens/narrows the timing window
//   teamMood: n                        team vibes delta (-2..+2): your teammates hit a little better or worse
//                                      (doubled for board members: they feel every swing in the clubhouse)
//   teammateTemp: [{ stat, amount }]   in-game: a boost for the teammate the card is about, rest of this game
//   temp: [{ stat, amount, games }]    temporary change for the next N games (games: 0 = rest of this game)
//                                      contact/power/speed/range/arm/pitch are 20-80 ratings (use ~3-5);
//                                      timing is career-mode only, in mood-style steps (-2..+2)
//   skipTraining: n                    lose N training sessions
//   setFlag: 'name'                    remember something for later events
//   special: 'name'                    engine hook (see SPECIAL HOOKS at bottom)
//
// conditions (all optional, on the event or on a variant's `when`):
//   onTeam / notOnTeam: 'Silver'       player's current team
//   position: 'OF'                     player's position group
//   requiresFlag: 'name'               only if an earlier event set this flag
//   teamFinish: 'last' | 'notLast'     where your team finished in the standings
//   rolled: 'name'                     engine rolled this outcome (see event.rolls)
//   oncePerCareer: true                never repeats
//   oncePerSeason: true                at most once a season
//   needsMascot: true                  only once the team has its mascot
//   captainOnly: true                  only when you're the captain
//   lateSeason: true                   only in the last quarter of the regular season
//   teammatePick: 'leastGames'         {teammate} is the guy who's missed the most games
//   always: true                       fires every time its step comes up
//   weight: n                          relative odds (default 1)

export const CAREER_EVENTS = [

  // ---------- OFFSEASON: ACEYS (every offseason) ----------

  {
    id: 'aceys',
    phase: 'offseason',
    step: 'aceys',
    always: true,
    title: 'The Aceys',
    rolls: { redraft: 0.25 },   // chance the board hijacks the night with a redraft
    variants: [
      {
        when: { rolled: 'redraft', notOnTeam: 'Silver' },
        title: 'The Aceys... Interrupted',
        text: 'Halfway through the Aceys, the board grabs the mic: full league redraft. The ceremony is over. Nobody gets their trophy. Your team finally had chemistry, and a guy who brings the good cooler. Gone.',
        choices: [
          { label: 'Lobby the board to cancel it', result: 'You send a 9-paragraph email. Nobody reads past paragraph 2.', effects: { mood: -1, points: 1, setFlag: 'redraftAnnounced', special: 'redraft' } },
          { label: 'Accept your fate', result: 'You quietly start scouting who you want to end up with.', effects: { mood: -1, setFlag: 'redraftAnnounced', special: 'redraft' } }
        ]
      },
      {
        when: { rolled: 'redraft', onTeam: 'Silver' },
        title: 'The Aceys... Interrupted',
        text: 'Halfway through the Aceys, the board grabs the mic: full league redraft. The ceremony is over. Nobody gets their trophy. For the first time in years, Silver has hope.',
        choices: [
          { label: 'Celebrate loudly', result: 'The other 10 teams take note. Screenshots are taken.', effects: { mood: 2, setFlag: 'redraftAnnounced', special: 'redraft' } },
          { label: 'Play it cool', result: 'You celebrate privately. In your car. For 20 minutes.', effects: { mood: 1, points: 1, setFlag: 'redraftAnnounced', special: 'redraft' } }
        ]
      },
      {
        text: 'The annual Aceys award ceremony is here. Somebody rented a room. There is a red carpet (a towel).',
        special: 'aceys', // engine picks an award from season stats, or "no award"
        choices: [
          { label: 'Give a speech', result: 'You thank your agent, your bat, and the ice cream truck.', effects: { mood: 1 } },
          { label: 'Heckle the winners', result: 'The room loves it. The winners do not.', effects: { mood: 1, points: 1 } }
        ]
      }
    ]
  },

  // ---------- OFFSEASON: GENERAL EVENTS (0-2 per offseason) ----------

  {
    id: 'board-formed',
    phase: 'offseason',
    step: 'events',
    oncePerCareer: true,
    title: 'The Board Is Formed',
    text: 'The league now has an official Board of Directors. There are bylaws. There may be minutes.',
    choices: [
      { label: 'Run for a seat', result: 'You win a seat. Meetings eat into your cage time, but you get a say in everything. From now on, everything that happens to the team hits you harder.', effects: { skipTraining: 2, points: 1, special: 'boardMember' } },
      { label: 'Let someone else handle it', result: 'You will complain about their decisions instead, as is tradition.', effects: { mood: 1 } }
    ]
  },

  {
    id: 'expansion',
    phase: 'offseason',
    step: 'events',
    oncePerCareer: true,
    weight: 0.5,
    title: 'Expansion!',
    text: 'The league is adding a 12th team: {expansion}. They need a whole roster: expect a wave of new players, and a few veterans jumping ship in the FA draft.',
    choices: [
      { label: 'Scout the new guys', result: 'You watch their pickup video twice. Knowledge is power.', effects: { points: 2, special: 'addExpansionTeam' } },
      { label: 'Welcome them with a beatdown', result: 'You circle their games on the schedule.', effects: { temp: [{ stat: 'power', amount: 5, games: 3 }], special: 'addExpansionTeam' } }
    ]
  },

  {
    id: 'under-28-banned',
    phase: 'offseason',
    step: 'events',
    oncePerCareer: true,
    title: 'Age Restriction',
    text: 'The league votes to kick out everyone under 28. You nervously check your license.',
    choices: [
      { label: 'Breathe a sigh of relief', result: 'You are old enough. The league just got a lot slower around you.', effects: { mood: 1, special: 'leagueSpeedDown' } },
      { label: 'Mourn the lost foot speed', result: 'Somewhere, a 26-year-old with a 4.5 forty is playing Wiffle ball alone.', effects: { points: 1, special: 'leagueSpeedDown' } }
    ]
  },

  {
    id: 'pickup-game',
    phase: 'offseason',
    step: 'events',
    title: 'Offseason Pickup Game',
    text: 'Somebody organized a pickup game in the offseason. In this weather. The RSVPs are mostly Maybe.',
    choices: [
      { label: 'Show up', result: 'Rusty, but you get real reps, and the guys who came appreciate it.', effects: { points: 2, teamMood: 1, temp: [{ stat: 'timing', amount: 1, games: 2 }] } },
      { label: 'Stay on the couch', result: 'Somewhere, the Sofa Kings nod in approval.', effects: { mood: 1, setFlag: 'stayedOnCouch' } }
    ]
  },

  {
    id: 'league-website',
    phase: 'offseason',
    step: 'events',
    oncePerCareer: true,
    title: 'A Website Appears',
    text: 'Some weirdo built an absurdly detailed league website. It has your spray chart. It has your acesBPI. It knows things.',
    choices: [
      { label: 'Check your acesBPI 40 times a day', result: 'You are now deeply aware of your splits.', effects: { points: 1, mood: -1 } },
      { label: 'Submit a stat correction', result: 'It is approved in 4 minutes. Who is this guy?', effects: { mood: 1 } }
    ]
  },

  {
    id: 'sofa-kings-return',
    phase: 'offseason',
    step: 'events',
    oncePerCareer: true,
    weight: 0.5,
    title: 'The Sofa Kings Return',
    text: 'Rumors confirmed: the Sofa Kings are rejoining the league. Hide your children. Hide your pitchers.',
    choices: [
      { label: 'Circle the date', result: 'They are on the schedule. You have one season to prepare.', effects: { points: 2, special: 'addSofaKings' } },
      { label: 'Request a trade to the Sofa Kings', result: 'Denied. They do not take walk-ons.', effects: { mood: -1, special: 'addSofaKings' } }
    ]
  },

  {
    id: 'super-team',
    phase: 'offseason',
    step: 'events',
    oncePerCareer: true,
    title: 'Super Team Alert',
    text: 'Your best teammate just left to form a super team with a bunch of other studs. The group chat is in shambles.',
    choices: [
      { label: 'Wish him well', result: 'Classy. Your team is weaker, but your conscience is clean.', effects: { mood: 1, special: 'superTeam' } },
      { label: 'Take it personally', result: 'Revenge game energy every time you see them. The dugout rallies around it.', effects: { mood: -1, teamMood: 1, special: 'superTeamRevenge' } }
    ]
  },

  // ---------- OFFSEASON: RIGHT BEFORE THE DRAFT ----------

  {
    id: 'redraft-cancelled',
    phase: 'offseason',
    step: 'preDraft',
    requiresFlag: 'redraftAnnounced',
    weight: 0.5,   // when a redraft is pending, odds it gets called off
    title: 'Redraft Cancelled',
    variants: [
      {
        when: { notOnTeam: 'Silver' },
        text: 'Never mind! The redraft is off. The cooler guy stays. (The FA draft is still on.)',
        choices: [
          { label: 'Take a victory lap', result: 'Your team is intact and you are thrilled.', effects: { mood: 2, special: 'cancelRedraft' } }
        ]
      },
      {
        when: { onTeam: 'Silver' },
        text: 'Never mind! The redraft is off. Silver remains Silver. (The FA draft is still on.)',
        choices: [
          { label: 'Stare into the distance', result: 'You hit the cage harder than ever. Out of spite.', effects: { mood: -2, points: 2, special: 'cancelRedraft' } }
        ]
      }
    ]
  },

  {
    id: 'tanking-accusation',
    phase: 'offseason',
    step: 'preDraft',
    weight: 0.6,
    title: 'Tanking Allegations',
    variants: [
      {
        when: { teamFinish: 'last' },
        text: '{team} finished dead last, and the league chat has noticed some suspicious lineups down the stretch. You are being accused of tanking for the #1 pick.',
        choices: [
          { label: 'Deny everything', result: 'The board opens an investigation. Fingers crossed. The dugout circles the wagons.', effects: { mood: -1, teamMood: 1, special: 'tankingProbe' } },
          { label: 'Admit it was strategy', result: 'Points for honesty. The board strips your #1 pick anyway, and your teammates are not thrilled you said it out loud.', effects: { mood: 1, points: 1, teamMood: -1, special: 'stripTopPick' } }
        ]
      },
      {
        text: '{accused} finished dead last, and the league chat thinks they tanked for the #1 pick. Screenshots of their lineup cards are circulating.',
        choices: [
          { label: 'Pile on in the league chat', result: 'The pressure works. The board opens an investigation.', effects: { mood: 1, special: 'tankingProbe' } },
          { label: 'Stay out of it', result: 'You use the time to get some swings in instead.', effects: { points: 1 } }
        ]
      }
    ]
  },

  {
    id: 'draft-in-laws',
    phase: 'offseason',
    step: 'postDraft',   // queued by the page after the draft, when the picks fit
    title: 'Family Feud',
    text: '{early} take {player} with pick #{pick}. Small problem: {player} is {inlaw}\'s brother-in-law, and {later} were counting on getting him a few picks later. The group chat goes nuclear.',
    choices: [
      { label: 'Grab the popcorn', result: 'Three days of screenshots, two deleted messages, and one very long voice memo. Then everyone moves on. Thanksgiving might be awkward.', effects: { mood: 1 } },
      { label: 'Remind everyone it\'s rec softball', result: 'Surprisingly, it works. Nobody quits, nobody gets traded, nothing bad happens. Thanksgiving might still be awkward.', effects: { teamMood: 1 } }
    ]
  },

  {
    id: 'aces-dome',
    phase: 'offseason',
    step: 'dome',        // queued by the page once the career has played four seasons
    oncePerCareer: true,
    title: 'The Aces Dome',
    text: 'It\'s official: the town approved the funding. The Aces Dome, proudly sponsored by Famous Dave\'s and UPS, opens this winter. That means a brand-new winter season: 10 games, indoors, no rainouts.',
    special: 'acesDome',
    choices: [
      { label: 'Cut the ribbon', result: 'The scissors are huge. The ribbon is barbecue-sauce red. The UPS guy delivers the first ball.', effects: { teamMood: 1, mood: 1 } },
      { label: 'Ask if the ribs are included', result: 'They are not. You ask again anyway.', effects: { mood: 1 } }
    ]
  },

  // ---------- OFFSEASON: FA DECISION (every offseason, skipped during a redraft) ----------

  {
    id: 'fa-decision',
    phase: 'offseason',
    step: 'faDecision',
    always: true,
    title: 'Free Agent Draft',
    text: 'The FA draft is coming up. A couple of guys around the league are putting their names in. Do you stay with {team}, or take your chances?',
    choices: [
      { label: 'Stay with {team}', result: 'Loyalty. You know where the good cooler is.', effects: {} },
      { label: 'Enter the FA draft', result: 'Your name is in the pool. Whoever picks you, that is home now.', effects: { special: 'declareFA' } }
    ]
  },

  // ---------- STORYLINE: THE TEAM VEGETABLE (between games, over a season) ----------

  {
    id: 'veggie-1',
    phase: 'between',
    chain: 'veggie',
    chainStep: 1,
    title: 'Garden Update',
    text: '{teammate} posts a photo in the team chat: a vegetable he grew in his backyard. He is extremely proud of it. What is it?',
    choices: [
      { label: 'An eggplant', result: 'It is huge. It is glossy. He is holding it with both hands. The chat goes quiet for a second.', effects: { setVar: { veggie: 'eggplant', mascot: 'Eggy' }, chain: 'next' } },
      { label: 'A zucchini', result: 'It is enormous. Easily two feet long. He is cradling it like a newborn.', effects: { setVar: { veggie: 'zucchini', mascot: 'Zuke' }, chain: 'next' } },
      { label: 'A carrot', result: 'It is a big carrot. An alarmingly big carrot. It has two legs, somehow.', effects: { setVar: { veggie: 'carrot', mascot: 'Charlie' }, chain: 'next' } }
    ]
  },

  {
    id: 'veggie-2',
    phase: 'between',
    chain: 'veggie',
    chainStep: 2,
    title: 'The Chat Has Notes',
    text: 'The replies to {teammate}\'s {veggie} photo are not about gardening. Someone says it looks a little suggestive. Fifteen people agree. {teammate} insists it is just a vegetable.',
    choices: [
      { label: 'Pile on with a winking face', result: 'The thread hits 200 messages. {teammate} is laughing too. Mostly.', effects: { mood: 1, chain: 'next' } },
      { label: 'Defend his gardening', result: 'You remind everyone that it is a hard-working {veggie}. The chat moves on to fantasy football. The moment has passed.', effects: { teamMood: 1, chain: 'end' } }
    ]
  },

  {
    id: 'veggie-3',
    phase: 'between',
    chain: 'veggie',
    chainStep: 3,
    title: 'Enhance',
    text: 'Someone runs the {veggie} photo through an AI app. Now it has arms. Then sunglasses. By lunch it is dunking a basketball, starring in a movie poster, and wearing a {team} jersey.',
    choices: [
      { label: 'Make one of it hitting a home run', result: 'Your version, the {veggie} launching one over the fence at Senior Field, becomes the most-liked post in chat history.', effects: { points: 1, chain: 'next' } },
      { label: 'Ask everyone to get back to work', result: 'The chat goes quiet. Somewhere, a {veggie} in sunglasses is forgotten.', effects: { chain: 'end' } }
    ]
  },

  {
    id: 'veggie-4',
    phase: 'between',
    chain: 'veggie',
    chainStep: 4,
    title: 'A Mascot Is Born',
    text: 'The AI {veggie} keeps turning up: on the lineup card, on the group chat photo, on the schedule. Someone starts calling him {mascot}. It sticks.',
    choices: [
      { label: 'Make {mascot} the official team mascot', result: '{mascot} is now the {team} profile picture. Opposing teams are confused, and a little jealous.', effects: { teamMood: 1, chain: 'next' } },
      { label: 'Let the joke run its course', result: '{mascot} fades away. The chat goes back to arguing about the rainout.', effects: { chain: 'end' } }
    ]
  },

  {
    id: 'veggie-5',
    phase: 'between',
    chain: 'veggie',
    chainStep: 5,
    title: '{mascot} Has Arrived',
    text: '{teammate} shows up to the game with a giant stuffed {veggie} wearing an Aces hat. {mascot} is real now, and he wants a spot in the dugout.',
    choices: [
      { label: 'Give {mascot} the best seat in the dugout', result: '{mascot} dances every time you get a hit. The umps pretend not to see him.', effects: { teamMood: 2, chain: 'next', special: 'mascot' } },
      { label: 'Leave him in the car', result: 'It is 90 degrees out. {mascot} does not make it. Nobody talks about it.', effects: { mood: -1, chain: 'end' } }
    ]
  },

  // ---------- BETWEEN GAMES ----------

  {
    id: 'named-captain',
    phase: 'between',
    oncePerCareer: true,
    weight: 0.6,
    title: 'Captain Now?',
    text: 'Surprise: you have been named captain. Nobody asked you. You have a lineup card now.',
    choices: [
      { label: 'Accept the C', result: 'You can set your own spot in the batting order. With great power comes great texting. The guys are glad it\'s you.', effects: { mood: 1, teamMood: 1, special: 'captain' } },
      { label: 'Pass', result: 'You dodge the responsibility. And the texting.', effects: { points: 1 } }
    ]
  },

  {
    id: 'illegal-player',
    phase: 'between',
    title: 'Who Is That Guy?',
    text: 'Turns out the team you just played had an illegal player on the field. He was very good.',
    choices: [
      { label: 'File a protest', result: 'The board rules in your favor. Forfeit win! The dugout feels vindicated.', effects: { teamMood: 1, special: 'forfeitWin' } },
      { label: 'Let it slide', result: 'Sportsmanship. Your teammates are furious, but you sleep well.', effects: { mood: 1, points: 1, teamMood: -1 } }
    ]
  },

  {
    id: 'league-chat-drama',
    phase: 'between',
    weight: 1.5,
    title: 'Drama in the League Chat',
    text: 'The league chat is on fire over a disputed call from three weeks ago.',
    choices: [
      { label: 'Weigh in', result: 'You make some valid points. Nobody changes their mind, and now half your own dugout is mad at the other half.', effects: { mood: -1, skipTraining: 1, teamMood: -1 } },
      { label: 'Mute the chat', result: 'Peace. Focus. You lock in for the next game.', effects: { temp: [{ stat: 'timing', amount: 1, games: 1 }] } }
    ]
  },

  {
    id: '500-messages',
    phase: 'between',
    weight: 1.5,
    title: '500 Unread',
    text: 'You look at your phone after the game. 500 messages. Something minor happened.',
    choices: [
      { label: 'Read all 500', outcomes: [
        { result: 'It was about a sunflower seed bag. You lose an evening.', effects: { skipTraining: 1 } },
        { result: 'All 500 were from one guy posting unnecessarily graphic messages. You cannot unsee them. You lose an evening.', effects: { skipTraining: 1 } },
        { result: 'Two guys made a bet on a game that involved neither of them. There were terms. There were witnesses. You lose an evening.', effects: { skipTraining: 1 } },
        { result: 'All 500 were one guy asking if anyone had the Dick\'s Sporting Goods 20% off coupon. Nobody did. You lose an evening.', effects: { skipTraining: 1 } }
      ] },
      { label: 'Mark all as read', result: 'Bold. One of those messages moved the game time. You show up in the 2nd inning, and the guys let you hear about it.', effects: { mood: 1, teamMood: -1, special: 'missFirstAtBat' } }
    ]
  },

  {
    id: 'aces-podcast',
    phase: 'between',
    weight: 1,
    oncePerSeason: true,
    title: 'The Aces Podcast',
    text: 'The Aces Podcast wants you on as a guest this week. They record tonight, which is also when you were going to train.',
    choices: [
      { label: 'Agree to the guest spot', outcomes: [
        { result: 'You go on for 90 minutes. 40 of them are about a sunflower seed bag. The guys play clips in the dugout all week. No training tonight, but the vibes are up.', effects: { skipTraining: 1, teamMood: 1 } },
        { result: 'You break down your own swing like you\'re on MLB Network. Nobody asked, and everybody loved it. No training tonight, but the vibes are up.', effects: { skipTraining: 1, teamMood: 1 } },
        { result: 'You give the whole team a shout-out by name, even the guy who never RSVPs. No training tonight, but the vibes are up.', effects: { skipTraining: 1, teamMood: 1 } }
      ] },
      { label: 'Decline', outcomes: [
        { result: 'You pass. The host spends ten minutes of the episode wondering out loud why. The dugout heard it, and so did you.', effects: { mood: -1, teamMood: -1 } },
        { result: 'You pass. They bring on a guy from another team instead, and he spends the hour roasting your team. You can\'t stop thinking about it.', effects: { mood: -1, teamMood: -1 } }
      ] }
    ]
  },

  {
    id: 'umps-threaten',
    phase: 'between',
    title: 'Ump Strike',
    text: 'The umps are threatening to stop showing up. Something about "the attitude of certain players."',
    choices: [
      { label: 'Apologize on behalf of everyone', result: 'They are back. You are now on their good side.', effects: { mood: 1, special: 'umpFavor' } },
      { label: 'Say they missed some calls anyway', result: 'They show up. They remember your name. The dugout loves you for it.', effects: { teamMood: 1, special: 'umpGrudge' } }
    ]
  },

  {
    id: 'famous-daves',
    phase: 'between',
    title: 'Postgame at Famous Dave\'s',
    text: 'After the game, the whole team rolls into Famous Dave\'s. The ribs are on the table. Do you eat?',
    choices: [
      { label: 'Dig in', result: 'Big mistake. Everyone who ate is sick by midnight. The group chat is a war zone. Nobody\'s at full strength for the next game.', effects: { teamMood: -1, temp: [{ stat: 'contact', amount: -5, games: 1 }, { stat: 'power', amount: -5, games: 1 }, { stat: 'speed', amount: -5, games: 1 }] } },
      { label: 'Just a Diet Coke', result: 'Smart. You spend the next day checking on everyone, and the guys remember who brought the Gatorade.', effects: { teamMood: 1 } }
    ]
  },

  {
    id: 'rainout-kid',
    phase: 'between',
    oncePerSeason: true,
    title: 'Rained Out',
    text: 'Your next game gets rained out. The makeup lands right on top of your kid\'s practice.',
    special: 'rainout',
    choices: [
      { label: 'Beg your wife to take the kid to practice', outcomes: [
        { result: 'She says yes. You owe her big, but you\'re at the game and the guys are fired up you made it work.', effects: { teamMood: 1 } },
        { result: 'She says no. The kid comes to the game, and you spend the whole night watching the playground instead of the pitcher.', effects: { temp: [{ stat: 'timing', amount: -1, games: 1 }, { stat: 'contact', amount: -3, games: 1 }] } }
      ] },
      { label: 'Bring the kid to the game', result: 'He has a great time. You do not see a single pitch clearly.', effects: { mood: 1, temp: [{ stat: 'timing', amount: -1, games: 1 }, { stat: 'contact', amount: -3, games: 1 }] } }
    ]
  },

  {
    id: 'wrong-jersey',
    phase: 'between',
    oncePerSeason: true,
    title: 'Wrong Jersey',
    text: 'You get to the field and realize you\'re wearing a {other} jersey. The whole dugout notices. The other team definitely notices.',
    choices: [
      { label: 'Play in it anyway', result: 'You hear about it all game. "Nice of {other} to lend us a guy."', effects: { teamMood: -1 } },
      { label: 'Turn it inside out', result: 'It somehow looks worse. The photo makes the group chat before the 2nd inning.', effects: { teamMood: -1, mood: -1 } }
    ]
  },

  {
    id: 'mascot-forgotten',
    phase: 'between',
    needsMascot: true,
    oncePerSeason: true,
    title: 'Where\'s {mascot}?',
    text: '{teammate} was supposed to bring {mascot} to the next game. {teammate} did not bring {mascot}. {mascot} is at {teammate}\'s house, alone.',
    special: 'mascotAway',
    choices: [
      { label: 'Demand answers in the group chat', result: 'There are no good answers. The dugout feels empty without him.', effects: { teamMood: -5 } },
      { label: 'Hold a moment of silence', result: 'It helps a little. Not much. The dugout feels empty without him.', effects: { teamMood: -5, mood: 1 } }
    ]
  },

  {
    id: 'ghost-teammate',
    phase: 'between',
    lateSeason: true,
    oncePerSeason: true,
    teammatePick: 'leastGames',
    title: 'Look Who\'s Back',
    text: '{teammate} has barely been seen all season. Tonight, out of nowhere, he\'s pulling into the parking lot.',
    choices: [
      { label: 'Go see what he\'s driving', outcomes: [
        { result: 'The convertible, top down, music up. Say what you want about his attendance, the man knows how to make an entrance. The dugout loves it.', effects: { teamMood: 1 } },
        { result: 'The pickup. No explanation, no apology, just a pickup truck and a dip of the chin. The dugout is not impressed.', effects: { teamMood: -1 } }
      ] }
    ]
  },

  {
    id: 'streaman-grill',
    phase: 'between',
    title: 'Mr. Streaman Fires Up the Grill',
    text: 'Before your next game, Mr. Streaman shows up with the grill. The smell hits the parking lot before he does.',
    choices: [
      { label: 'Grab a burger', result: 'Perfect. Everyone is in a great mood, and the other team is jealous.', effects: { teamMood: 1, mood: 1 } },
      { label: 'Thank him and stay locked in', result: 'You save the burger for after. The whole team plays loose.', effects: { teamMood: 1, temp: [{ stat: 'timing', amount: 1, games: 1 }] } }
    ]
  },

  {
    id: 'injury-support',
    phase: 'between',
    oncePerCareer: true,
    title: 'Aces Take Care of Their Own',
    text: 'A leaguemate went down with a serious injury. Within a day, every team in the league is pitching in to help him and his family.',
    choices: [
      { label: 'Chip in', result: 'Rivalries are paused. This is what the league is about.', effects: { mood: 2, teamMood: 1 } },
      { label: 'Bring dinner over', result: 'Rivalries are paused. This is what the league is about.', effects: { mood: 2, teamMood: 1 } }
    ]
  },

  // ---------- INJURIES (queued by the page after a game; see INJURIES in js/domain/sim-career.js) ----------

  {
    id: 'nagging-injury',
    phase: 'injury',
    title: 'Something Doesn\'t Feel Right',
    text: '{injury}. You felt it {felt}, and it\'s still barking the next morning.',
    choices: [
      { label: 'Sit out the next game', result: 'Ice, rest, and more stretching than you\'ve done in years.', effects: { special: 'sitOut' } },
      { label: 'Play through it', outcomes: [
        { weight: 3, result: 'It holds up, mostly. You\'ll feel it for a few games.', effects: { special: 'playHurt' } },
        { weight: 1, result: 'It grabs on your first swing in warmups. You\'ll have to sit the next one, and it lingers after that.', effects: { special: 'playHurtWorse' } }
      ] }
    ]
  },

  // ---------- PRE-GAME (captains) ----------

  {
    id: 'no-pitcher',
    phase: 'pregame',
    captainOnly: true,
    oncePerSeason: true,
    title: 'Whoops, No Pitcher',
    text: 'A water main broke at {pitcher}\'s office and he\'s stuck at work. First pitch is in 20 minutes. Somebody has to pitch, and you\'re the captain.',
    special: 'youPitch',
    choices: [
      { label: 'Grab the ball', result: 'You take the mound. The dugout goes very quiet. Someone mutters "here we go."', effects: { teamMood: -2 } },
      { label: 'Grab the ball and promise wings after', result: 'You take the mound. The wings help a little, but the dugout is still nervous.', effects: { teamMood: -2, mood: 1 } }
    ]
  },

  // ---------- IN-GAME ----------

  {
    id: 'ice-cream-truck',
    phase: 'ingame',
    trigger: 'beforeAtBat',
    title: 'Is That... the Ice Cream Truck?',
    text: 'The ice cream truck just pulled up behind the backstop. It is playing the song.',
    choices: [
      { label: 'Grab a cone between innings', result: 'You buy a round for the whole dugout. Delicious. Your focus is shot, but the guys love you.', effects: { mood: 1, teamMood: 1, temp: [{ stat: 'timing', amount: -2, games: 0 }] } },
      { label: 'Stay locked in', result: 'You have discipline. You also have regrets.', effects: { points: 1 } }
    ]
  },

  {
    id: 'teammate-bunted',
    phase: 'ingame',
    trigger: 'afterTeammateAtBat',
    title: 'He Bunted.',
    // Bunting is an automatic out in the Aces, so this only follows an out.
    texts: [
      { kinds: ['GO', 'PO'], text: '{teammate} squared around and bunted. In men\'s softball. Everyone knows you can\'t bunt in softball. Automatic out. Has he lost his mind? Both dugouts are silent.' },
      { kinds: ['GO', 'PO'], text: '{teammate} just bunted. On purpose. It\'s an automatic out, it has always been an automatic out, and he did it anyway. Somebody check on him.' },
      { kinds: ['GO', 'PO'], text: 'Nobody saw it coming, because nobody has ever been crazy enough to try it: {teammate} laid down a bunt. Automatic out. He\'s jogging back to the dugout like nothing happened.' }
    ],
    choices: [
      { label: 'Roast him', result: 'The group chat gives him a new nickname. It is not flattering. It will outlive us all. Hilarious, but the dugout gets a little tense.', effects: { mood: 1, teamMood: -1 } },
      { label: 'Slow clap', result: 'The other team starts clapping too. Everyone is laughing, including him. Mostly.', effects: { mood: 1 } },
      { label: 'Silent treatment', result: 'He knows what he did. You channel it into your next swing.', effects: { temp: [{ stat: 'power', amount: 5, games: 0 }] } },
      { label: 'Defend him', result: '"It caught them totally off guard!" Nobody buys it, but the dugout stays loose, and he looks like he wants to make it up to everyone.', effects: { teamMood: 1, teammateTemp: [{ stat: 'contact', amount: 5 }] } }
    ]
  },

  {
    id: 'ump-ejects-teammate',
    phase: 'ingame',
    trigger: 'afterTeammateAtBat',
    weight: 0.7,
    title: 'Tossed!',
    texts: [
      { kinds: ['K'], text: '{teammate} did not love that strike call. Words were exchanged. Then more words. He has been ejected.' },
      { kinds: ['K'], text: '{teammate} is sure strike three was a flat pitch, or way too high, depending on when you ask. The ump disagrees. Loudly. He has been ejected.' },
      { kinds: ['GO', 'FC', 'DP'], text: '{teammate} was called out on a bang-bang play at the bag. Safe by a mile, according to him. The ump has heard enough. He has been ejected.' }
    ],
    choices: [
      { label: 'Pull him back to the dugout', result: 'Cooler heads prevail. You are down a bat for the rest of the game, and he thinks you should have had his back.', effects: { points: 1, teamMood: -1, special: 'ejectTeammate' } },
      { label: 'Get in the ump\'s face too', result: 'Now you are both tossed. Worth it? The dugout thinks so.', effects: { mood: 1, teamMood: 1, special: 'ejectBoth' } }
    ]
  },

  {
    id: 'ump-ejects-you',
    phase: 'ingame',
    trigger: 'afterYourStrikeout',
    weight: 0.5,
    title: 'Strike Three?!',
    texts: [
      { text: 'The ump just rang you up on a pitch that landed behind the plate. Allegedly.' },
      { text: 'Strike three on a pitch with no arc at all. That was flat. Everyone saw it was flat. The ump did not see it was flat.' },
      { text: 'Strike three on a pitch that came down from orbit. Way over the height limit, and the ump called it anyway.' }
    ],
    choices: [
      { label: 'Walk away', result: 'You bite your tongue. It stings for an inning.', effects: { mood: -1 } },
      { label: 'Let him have it', result: 'You are ejected. Your speech will be quoted in the group chat for years, and the dugout is fired up.', effects: { mood: 1, teamMood: 1, special: 'ejectSelf' } }
    ]
  },

  {
    id: 'outfield-branch',
    phase: 'ingame',
    trigger: 'ballHitToYou',
    position: 'OF',
    title: 'The Branch',
    text: 'A ball rolls right under the giant branch lying in the outfield. Nothing you could do.',
    special: 'autoErrorOF',
    choices: [
      { label: 'Drag it off the field between innings', result: 'Hero. Nobody else was going to do it, and the whole dugout noticed.', effects: { points: 1, teamMood: 1 } },
      { label: 'Blame the branch in the group chat', outcomes: [
        { result: 'You post the photo. It is basically a tree. The chat agrees: nobody was catching that. The branch has a nickname now.', effects: { mood: 1 } },
        { result: 'You post the photo. It is a twig. Maybe a stick. Someone circles it in red. The chat has a field day, and the screenshot gets pinned.', effects: { mood: -1 } }
      ] }
    ]
  }
];

// ---------- SPECIAL HOOKS (engine implements these) ----------
// redraft            - this offseason's draft becomes a full redraft (every player in the pool)
// cancelRedraft      - undo a pending redraft; the normal FA draft still runs
// aceys              - pick an award from season stats (MVP, Batting Title, Iron Man, etc.)
// boardMember        - add "Board" tag on the career card
// addExpansionTeam   - a 12th team joins (random: Aces Maroon / Pink / Yellow): runOffseason({ expansion: true })
// leagueSpeedDown    - all opponent speed ratings -5 for the season
// addSofaKings       - add the Sofa Kings (boss team) to next season's schedule
// superTeam          - move your team's best player to a new stacked opponent
// superTeamRevenge   - same as superTeam, plus +5 power in games against them
// tankingProbe       - board investigates the last-place team: 50% they lose the #1 pick
// stripTopPick       - last-place team drops to the last pick of round 1
// declareFA          - put the career player into this offseason's FA draft pool
// captain            - unlock choosing your batting order spot
// forfeitWin         - flip the last loss to a forfeit win (forfeits count in standings)
// missFirstAtBat     - next game, player's first plate appearance is skipped
// umpFavor           - slightly wider strike zone feel (+1 timing) for 3 games
// umpGrudge          - slightly tighter (-1 timing) for 3 games
// ejectTeammate      - that teammate is out for the rest of the game (lineup shrinks)
// ejectBoth          - teammate and the career player are both out; also umpGrudge
// ejectSelf          - career player is out for the rest of the game; also umpGrudge
// autoErrorOF        - this fielding play is an automatic error, not charged to you
// mascot             - the team gets its mascot ({veggie}): he dances in the dugout when you get a hit
// mascotAway         - the mascot misses the next game
// rainout            - your next game moves to the end of the schedule
// acesDome           - the Aces Dome opens: a winter season (10 games, indoors) joins the calendar
// youPitch           - your regular pitcher misses this game and you pitch all of it
// sitOut             - injured: sit out the next game (simmed without you)
// playHurt           - injured: play through it, with a small dip for a few games
// playHurtWorse      - injured: the dip, and you sit out the next game anyway
