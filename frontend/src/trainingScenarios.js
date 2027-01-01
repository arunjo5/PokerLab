// Each row is an authored situation. Suit permutations, bet sizes and random
// practice deals do not count as additional entries in the catalog.
const starts = [
  ['AA', 'Aces benefit from building the pot while every other pair is behind. Limping can let several hands see a cheap flop.'],
  ['KK', 'Only aces start ahead. A raise gets value from smaller pairs and makes unpaired aces pay to see the flop.'],
  ['QQ', 'Queens dominate lower pairs. A single open still contains many unpaired broadway hands.'],
  ['JJ', 'Jacks have immediate value. An overcard on the flop can slow the action, so collect value from weaker hands now.'],
  ['TT', 'Tens can win without improving. Position helps control the pot when two overcards flop.'],
  ['77', 'A middle pair can win at showdown unimproved against a wide range. It relies more on flopping a set against a tight range.'],
  ['44', 'Small pairs rarely improve on the flop. Deep stacks make a set more valuable, while a large raise eats into that upside.'],
  ['22', 'Every unpaired flop has three overcards. The price and the money left behind determine whether chasing a set makes sense.'],
  ['AKs', 'Ace-king suited blocks both aces and kings, dominates weaker aces and can make the nut flush.'],
  ['AKo', 'Holding an ace and a king cuts AA and KK from six combinations each to three each. A raise also gets value from worse aces.'],
  ['AQs', 'This suited ace can make the nut flush and strong top pairs. It retains equity well when a raise gets called.'],
  ['AJo', 'Ace-jack dominates many late opens. Against a tight early opener, hitting the ace can still leave you behind AQ or AK.'],
  ['A9o', 'A nine kicker is vulnerable against a strong continuing range. Fewer players left to act makes stealing the blinds more attractive.'],
  ['A5s', 'The ace blocks premium hands and the five can make a wheel. Suitedness gives the hand another way to continue past the flop.'],
  ['A3o', 'A weak offsuit ace often wins only a small pot when ahead and pays a better kicker when behind.'],
  ['KQs', 'Both cards can flop a strong pair. The suited connection also gives you strong draws on many middling boards.'],
  ['KJo', 'King-jack offsuit can be dominated on either high card. Watch how many stronger broadway hands the opener represents.'],
  ['K9s', 'The suit gives this king some drawing value. Its kicker becomes a liability when several players can still enter.'],
  ['QJs', 'Two connected high cards can flop top pair, a straight draw or a flush draw. Position helps realize that equity.'],
  ['Q7o', 'There is no five-card straight that uses both of these ranks. A weak queen is the most likely costly pair.'],
  ['JTs', 'Jack-ten suited can use both cards in four different straights. It benefits from position and chips left to bet after the flop.'],
  ['98s', 'Connected cards can make disguised straights. A small flush can still lose a large pot to a higher flush.'],
  ['65s', 'This connector gets most of its value from draws. A short stack leaves little room to profit from hitting one.'],
  ['72o', 'These ranks cannot make a straight together and share no suit. Even flopping one pair rarely gives you a comfortable value hand.'],
];

// Exact cards on both sides allow enumeration rather than a Monte Carlo estimate.
const matchups = [
  ['AhKh','QcQd','Qh7h2c','QQ QJs KQs','A heart can complete your flush, but the set can redraw to a full house if the board pairs.'],
  ['9s8s','AsAd','7s6d2s','AA 77 66','A five or ten makes a straight. The spades among those cards already count toward the flush draw.'],
  ['AcAd','KsKh','Kd8s2c','KK AKs KQs','The kings have a set. A single ace can reverse the lead, but a case king can reverse it again.'],
  ['JdJh','AsKc','9h6d3s','AKs TT QQ','The overcards have six direct pair outs. Two running cards can also change which five cards play.'],
  ['QhJh','AhTh','Kh8h2d','ATs AKs 88','Both hands draw to hearts. The ace dominates your flush draw, so look for pairs and straights too.'],
  ['6d6c','AsKs','Ah6s2s','AKs AQs 22','Your set leads the flush draw. A paired board can give you a full house even if a third spade arrives.'],
  ['Ts9c','7h7s','8d6s5c','77 97s 87s','A seven would make a ten-high straight, but two sevens are already in the other hand.'],
  ['Ad5d','KcKh','4s3c2h','KK 44 65s','The wheel is already made. Some runouts put a straight on the board for a split.'],
  ['KsJs','QhTh','AsTd9c','QTs ATs JJ','A queen makes Broadway. One queen is already held, and two more spades would make the nut flush.'],
  ['JcTc','AsAd','9d8h2s3d','AA 99 JTs','Every seven and queen wins. Both ends of the draw are live.'],
  ['AcAd','KdKh','Kc2s3h4d','KK A5s QQ','A five makes a wheel and either remaining ace gives you the higher set.'],
  ['6s6h','AhQh','6dKs5h2h','AQs KQs AKs','A heart can give the opponent a flush, but the king of hearts also pairs the board for your full house.'],
  ['4s3s','9c9h','5s6s9dKs','99 KQs 55','The flush leads. A board pair gives the set a full house or quads.'],
  ['Ts9s','Td9d','QsJs2c8d','T9s QQ JJ','Both players hold the same straight. A spade lets you win outright and other rivers split the pot.'],
  ['AhKd','AcKh','QdJsTs2c','AKs KQs TT','Both hands already make Broadway. No single river can make a flush or give either player a higher straight.'],
  ['AcQc','AsKd','Ad7c4c2s','AKs AJs 77','Three queens and nine clubs win. The opponent has no club that could remove one of those outs.'],
  ['8s8h','JcJd','8dJh2s4c','JJ QQ KK','Only the last eight makes quads. A paired board gives both players a full house and the higher set still wins.'],
  ['7s6s','QdQh','8s9h2cTc','QQ JJ 76s','Your straight is complete, but the four jacks give the queens a higher one. One river cannot turn an overpair on this unpaired board into a full house.'],
];

// Hole cards, board, nominal bet as a fraction of the original pot, study note.
const prices = [
  ['AsJs','Ks7s2d',0.5,'A flush draw can win a big pot. The price calculation comes first, before estimating any future payoff.'],
  ['9c8c','7h6s2d',1,'The open-ended draw affects your chance to win. It does not change how much you must invest.'],
  ['KcQd','Kh8s5c',1/3,'A small continuation bet gives top pair a low break-even threshold.'],
  ['Ac5c','4c3dKs',0.75,'A gutshot and a backdoor flush can overlap. The price is independent of how you count those draws.'],
  ['JhJd','As9h2s',0.25,'Ignore what you paid before the flop. Those chips are already in the pot.'],
  ['QhTh','Jh9d4h',1.5,'A large bet can put pressure even on a strong draw. Include the other player’s bet in the reward.'],
  ['AdKd','8d5dQc3s',0.6,'With one card to come, you can compare the price against the fraction of clean winning rivers.'],
  ['QcQd','Th7s4dAc',1,'The ace changes hand strength. It leaves the price of calling a given bet unchanged.'],
  ['7c6d','8h5cKd2s',0.5,'Compare the required share with the chance of hitting either end of your straight draw.'],
  ['Ts9s','Qs8c3s4d',1.25,'Some straight outs also make a flush. Count each river once when estimating the equity available at this price.'],
  ['Ah4h','AdKsJc7d',0.4,'A weak kicker matters when estimating wins and chops. Include your share of any split pot.'],
  ['JcTd','9c8h2s6h',2/3,'Future bets are excluded here, so the threshold uses only the chips in the pot after this call.'],
  ['KhQd','KcTs8s4d2c',1.25,'The missed spade draw is a possible bluff. The price tells you how often the betting range must lose to you.'],
  ['8h8s','Ks7c3d2h2d',0.5,'If you beat only bluffs, the break-even equity also gives the required bluff frequency.'],
  ['AdTs','Ac9c7dJs4c',2,'The larger the bet, the more equity you need. The threshold still stays below half before rake.'],
  ['9h9d','AhKcQsTsJd',0.75,'Broadway plays for both players. A guaranteed half of the pot is worth comparing with the call price.'],
  ['6d5c','Kh6s4c4s3h',1/3,'A small river bet gives a bluff catcher a better price than a large polarized bet.'],
  ['TcTd','Js9h9s5d3c',1,'The chips already invested belong to the pot. Only the additional call is at risk now.'],
];

// River models use explicit groups of starting hands. The first group stays
// in every betting range. The second group widens it for more frequent bets.
const bluffCatchers = [
  ['AsJc','Ah9d6d3s2c','AQs AKo 99','QJs KQs T8s','Top pair beats the missed straight draws. Holding a jack removes some QJ bluffs.'],
  ['KdTc','Kh8h5c4s2d','KQs 88 55','QJs JTs AQo','Neither of your cards is a heart. The missed heart draws remain available to the bettor.'],
  ['QhJs','Qs9c7c4d2s','AQo KQs 99','T8s JTs A5s','The jack removes some open-ended draws that missed. A queen also blocks stronger top pairs.'],
  ['9h9s','Jc8d5s2c2h','AJs KJs QQ','T9s 76s AQs','Both nines reduce T9 bluffs. The paired deuce gives every jack a higher two pair than yours.'],
  ['Tc8c','Ts7h4h3dKs','KQs ATs 77','QJs 98s A5s','A king improved several overcards. The missed hearts and the 98 straight draws remain plausible bluffs.'],
  ['AhQd','AdJd8s6c3d','AKo JJ 88','T9s KQs 75s','The queen of diamonds removes high flushes. Check how many suited straight draws also completed a flush.'],
  ['JsJh','Qc9s5c2h7d','KQs AQs 99','AKs KTs AKo','The jacks beat missed overcards but lose to every queen in this model. A raise risks folding the hands you beat.'],
  ['Ac8s','AsTd7h7c4d','AQo AKs 77','QJs KQs KJs','The board ten plays as a kicker with your aces and sevens. A higher ace can still use its own kicker.'],
  ['7s6d','7c5c3sQd2h','AQs 55 33','JTs KJs T9s','The river leaves the club draws unpaired. Second pair can catch missed high cards while losing to queens.'],
  ['KhQc','QsTd6h6c2s','AQo TT 66','J9s KJs 98s','Your king cuts down KJ, a natural missed draw. The paired six leaves trips and full houses in the betting range.'],
  ['ThTd','Ks9d4h3s8c','KQo 99 44','QJs A5s AQs','The eight improves some straight draws, but QJ still needs a ten. Your tens beat those missed broadways.'],
  ['Jd9d','Jh8s4s5h2c','AJs KJs 88','QTs T9s KQs','The two flush draws both miss. Holding two diamonds leaves the spade and heart combinations intact.'],
  ['Ks7s','KcQh9h4d4c','AKo KQs 99','J8s ATs T8s','Your seven no longer plays. The queen serves as your kicker, while AK keeps an ace kicker.'],
  ['8c8h','As7s3d5hJc','AQs AJs 77','KQs T9s KTs','The jack is an overcard but does not pair KQ or T9. Your pair beats both hands.'],
  ['AcTd','Ad8d7s5c3h','AJs AQs 88','J9s QJs KQs','J9 needed a ten or a six. Holding a ten does not remove the J9 combinations themselves.'],
  ['Qd8d','QcTs6s3h2h','KQs AQo TT','J9s KJs AJs','A king or an eight would complete J9. Neither arrived, leaving a natural missed draw.'],
  ['JcTs','Th8h4c4d3s','ATs QQ 88','97s QJs KQs','The jack blocks some QJ combinations. A missed nine-high draw still has no reason to value bet here.'],
  ['5h5d','9s7s2c2dKh','AKs KQs 99','86s JTs AQo','A king improves the K-high hands. Your low pocket pair can still beat an unpaired ace or a missed straight draw.'],
  ['As9h','9c6d3cQd2s','KQs QQ 66','T8s JTs 87s','The queen demoted top pair to second pair. Neither the front-door clubs nor the turned diamonds completed.'],
  ['KdJc','KsJd9h7h3h','KK JJ T8s','AQo Q8s A5s','Top two pair loses to a straight, set or flush. Some suited hands now have a flush while their other suits missed.'],
];

// Leading spots include value, bluff and showdown candidates. Plan labels
// guide discussion and are deliberately not exposed before a decision.
const riverLeads = [
  ['Ac5c','KcJc2c8s3d','KQs AKs KJo JJ 88 QTs','value','Your ace-high flush beats all lower flushes. A king and two pair can also pay off a bet.'],
  ['7s7d','7hKdKh2c5d','KQs AKs KTs AA QQ','value','Sevens full beats trips. A king is an attractive bluff catcher for the other player.'],
  ['QhJh','Ts9s8c2d3h','J7s 76s TT 99 ATs','value','You have the highest straight. Smaller straights and sets give you several plausible callers.'],
  ['AhQc','AdTd6c4h2s','AJs A9s KTs ATs TT','thin','Weaker aces can call, but two pair and sets are also possible. Large bets may isolate you against better hands.'],
  ['KdJs','Kh9s6c2c4h','KTs K8s A9s KQs 99','thin','Kicker quality matters against the other kings. Second pair is more likely to pay a modest price.'],
  ['8c7c','QsJh6c5dAs','KQs JTs QTs ATs 99','bluff','The four and nine both missed. Eight high has little showdown value and the ace puts pressure on a queen.'],
  ['As6h','KsQs4d3s2c','KQo AA QJs 64s 88','bluff','The ace of spades removes every nut flush. You still need enough folds from pairs to justify a bluff.'],
  ['Th9h','Jd7c2h4hAc','JTs 88 KJs AQs KK','bluff','The straight and flush draws missed. The ace may scare a jack but also improves the ace-high portion of the range.'],
  ['9c9d','Qd8h3s3cKs','AQs KQs 88 77 AJs','showdown','A smaller pair or ace high can lose at showdown. Betting often folds those hands and gets called by something stronger.'],
  ['Ad6s','AhKc9d8d7h','AKs QJs JTs JJ KQs','showdown','Jack-ten makes a straight. Top pair retains showdown value against kings and missed broadways.'],
];

const exploitFacing = [
  ['8s7s','8c5h2d2sQc','AQo QQ 55','AJs JTs 76s','A bet on the queen can represent top pair. A frequent bettor may also take this line with a missed straight draw.'],
  ['KcKs','Ac7h4h6c2s','AQs AJs 77','QJs T9s KQs','The ace is bad for kings. An opponent who checks most missed draws gives you fewer hands to catch.'],
  ['JhTc','Jc7c6d3h2s','AJs KJs 66','98s T8s AQs','Both a higher jack and a missed draw can bet. The ten removes some T8 bluffs but leaves 98 untouched.'],
  ['AcQh','AsTh5c4c9s','AKo ATs TT','KJs QJs 76s','Your hand is strong in absolute terms. If the bettor reserves this line for big hands, the relative strength is lower.'],
  ['Qc9s','Qh7h6c4sKd','KJs KQs 77','JTs A8s T9s','The overcard favors some river bets. A missed heart draw must actually bluff for your queen to earn a call.'],
  ['TsTd','Jh9d3s4s7c','QJs AJs 99','KQs AQs AKs','Tens block some straight combinations while leaving missed overcards available. Frequency helps set a starting assumption.'],
];

const exploitLeads = [
  ['AsAh','Ad8d2c4s7h','AJs AQs 88 77 65s','value','Top set has many worse hands to charge. A six with a five makes the highest straight on this board.'],
  ['JcTc','Qc9c8cAh4s','AKo QQ AA KQs KJs','value','Your straight flush cannot lose. The trade-off is between getting a call now and inviting a bet.'],
  ['KcQh','Kd7c4s3h2d','KJs KTs AKs 77 99','thin','A king with a worse kicker or a pocket pair might call once. A raise is uncomfortable against this mix.'],
  ['Ah8h','AcTc6s2d2s','A7s A5s TT KTs AQs KK QQ','thin','The board ten plays with aces and deuces for both weak aces. A ten or a pocket pair is a better value target.'],
  ['7d6d','9c5h3dJhQs','JTs QTs 88 A9s KK','bluff','The draw needed a four or eight. A low pair may fold to pressure while two big cards connected with this runout.'],
  ['Ah4c','KhTh2s8h9d','KQo QQ JTs 88 ATs','bluff','The ace of hearts blocks the nut flush. A player who calls a pair anyway reduces the value of this blocker.'],
  ['6c6d','QcJs2s3hKs','KQs JTs 99 A5s 55','showdown','The king completes some broadway draws. You can still beat a small pair and some ace-high hands by checking.'],
  ['QdJc','QcTs8s4d7h','KQs QTs J9s 99 AJs','showdown','A nine with a jack has a straight. Betting top pair runs into better queens while missed draws can fold.'],
];

// A sizing target is expressed as the desired next-street stack-to-pot
// ratio, or the largest/smallest profitable bet under a stated call rule.
const sizes = [
  ['AsAd','Ah9s4c','plan',1,'Top set can build a pot now. A turn shove leaves one decision after the flop.'],
  ['JsTs','Qh9h8s','plan',0.75,'You hold the highest straight. A heart could slow the action, so decide how much to put in before the turn.'],
  ['AcQc','Kc8c4d','plan',0.5,'A nut flush draw can keep betting on several turns. Planning the next bet prevents an awkward stack size.'],
  ['KhKd','Qs7h2c','plan',1.25,'A smaller flop bet preserves a larger shove relative to the turn pot.'],
  ['7c7h','7sAd6s3c','plan',1,'A call puts two copies of the turn bet into the pot while using only one copy of your stack.'],
  ['KcJc','QcTc3s9d','plan',0.5,'The straight is complete. Putting more in now leaves a smaller fraction of the pot to bet on the river.'],
  ['QhQs','Qd6h6s4d','plan',0.75,'Your full house is strong enough to plan for stacks. Work backward from the river size.'],
  ['Ah5h','Th7h2s4d','plan',0.33,'The wheel and flush draws give you several good rivers. The target here concerns stack geometry, independent of which card arrives.'],
  ['AcKc','QcJcTc2d8s','ceiling',0.75,'A royal flush always wins. Every extra chip the opponent calls adds a chip to your profit.'],
  ['9h9s','9d9cJs5h2s','ceiling',1,'Quads can charge the full amount a bluff catcher will pay. A larger size would lose that call.'],
  ['AhKh','Qh7h4h6s2d','ceiling',0.5,'The nut flush wins against every possible holding here. Maximize the amount that still gets called.'],
  ['8s7d','Qd6d5sAc2h','floor',0.4,'The missed straight draw has little showdown value. Once a bluff forces the fold, increasing the risk buys no additional folds.'],
  ['Tc8c','9h7c3cKsAs','floor',0.67,'The opponent’s threshold determines the cheapest successful bluff. A size just below it still gets called.'],
  ['5c4s','Ks6s3dJcQh','floor',0.8,'Several overcards landed and your draw missed. Use the smallest size that meets the fold condition.'],
];

// Evaluate each class against the visible cards. A class qualifies whenever
// at least one legal suit combination satisfies the question.
const reads = [
  ['AcQs','Kh8s3d','set','KK 88 33 AKs K8s AA QJs','A pocket pair needs one matching board card. Two different paired ranks make two pair instead.'],
  ['Th9h','AcJs5d','two pair','AJs A5s J5s AA AQo 55 JTs','Two different hole ranks must each pair this unpaired flop.'],
  ['Jh8h','7s4c2d','overpair','88 TT AA 77 66 AKo 44','Compare the pocket pair with the highest board rank. A pair matching the seven makes a set.'],
  ['QcTd','Jh9h4c','flush draw','AKs T8s 76s AKo 99 JTs QJo','Only two hearts in hand reach four hearts. The jack and nine of hearts are already on the board.'],
  ['AsKd','8c7h6d','straight','T9s 95s 54s JTs 98s 55 87s','There are three ways to fit both hole cards around the connected eight, seven and six.'],
  ['QdTc','Ac4s2d3h','straight','A5s 65s 55 KQo A4s 22 AKs','Any available five completes at least a wheel. A six together with a five makes a higher straight.'],
  ['AhQc','KsTs4s8d','flush','AJs 97s QJs KQs TT AJo T9s','A made flush needs both hole cards in spades. The king and ten of spades cannot also be in a hand.'],
  ['Kc7d','Jh9d4c2s','set','JJ 99 44 22 AJs 77 J9s','A turn card can make a new set. Pairing two different board cards is a different hand class.'],
  ['7s6s','QdJc8d4s','flush draw','AKs T9s AKo QJs JJ KQo 88','Two diamonds in hand are required. Offsuit hands can hold at most one diamond.'],
  ['Ad9h','KcKsJh3s','full house','KJs K3s JJ 33 AKs AA J3s','A king plus a matched side rank or a pocket pair matching either side card makes a full house.'],
  ['8c6c','AcKhTsQd3h','straight','AJs JTo JJ KQs 98s AA 55','A jack bridges the four broadway ranks. Suitedness is irrelevant on this board.'],
  ['9c9d','KhJh7h4c2s','flush','AQs T9s 65s AKo QJo KQs 77','A suited class must still have its heart combination available. The king of hearts is on the board.'],
  ['AcTd','8h8s5d5c2s','full house','A8s K5s 22 85o 88 AA 99','An eight or five can use the other board pair. Pocket deuces make deuces full, while the last two eights make quads.'],
  ['JdTs','9s7s4c3h2d','overpair','TT JJ QQ 99 88 AKo 44','An overpair stays higher than every board card, even after an uneventful river.'],
  ['KcQc','AsTh6s4d3d','two pair','ATs A6o T4s 43s TT KK AKo','Each rank of these unpaired starting hands must appear on the board.'],
];

// Correct choice first in source only. Display order is seeded per exercise.
const textures = [
  ['QdJs','As7h2c','What can an opponent hold as the current nuts?','Set of aces','Ace-high flush','Wheel','Two pair','Three suits rule out a flush. The seven and ace cannot fit into a single five-card straight with the deuce.'],
  ['AcKd','JhTh9s','Which class can already hold the highest straight?','KQ','Q8','87','AK','A king and queen complete a king-high straight. The ace does not connect to the nine.'],
  ['QsTs','Ah8h4h','Which holding can have the nut flush?','K♥ Q♥','Q♥ J♥','K♥ K♣','A♣ A♦','The ace of hearts is on the flop. The king and queen are the highest two hearts left.'],
  ['KsQc','8h8d2s','Which hand has the highest possible category now?','Pocket eights','Pocket deuces','Ace-eight','Pocket aces','Both remaining eights give quads. Pocket deuces make a full house and one eight alone makes trips.'],
  ['Ad7d','6c5h4s','How many different two-rank holdings flop a straight?','Three','One','Two','Four','Eight-seven, seven-three and three-two each complete a different straight. Other suits of the seven remain available.'],
  ['KdKh','Qh8s2c','What can one turn card make possible?','A full house','A flush','A straight flush','A royal flush','Pairing a board rank can fill up a flopped set. A rainbow flop cannot put three of one suit on the board by the turn.'],
  ['Js9s','Ts8d2c7h','What is your best made hand?','Jack-high straight','Ten-high straight','Open-ended draw','Pair of jacks','The seven connects seven, eight, nine, ten and jack. No flush is possible yet.'],
  ['AcTh','As7s2d2h','Which flop holding just became a full house?','Pocket sevens','Ace-king','Pocket kings','Seven-five','The sevens make three of a kind and the paired deuces supply the second rank.'],
  ['AhAd','KhQh4h7c','Which hand category does your ace of hearts rule out for an opponent?','Ace-high heart flush','King-high heart flush','Set of kings','Two pair','The ace cannot be in two hands. An opponent can still hold two lower hearts while you draw to a flush.'],
  ['KcQd','AsKsQsJs','Which single card completes the nuts?','Ten of spades','Nine of spades','Ten of hearts','Ace of clubs','Four suited broadway cards need the ten of the same suit for a royal flush.'],
  ['Jc8c','9h9s9d5c','What does a pocket pair of kings make?','Nines full of kings','Kings full of nines','Four nines','Two pair','The three nines are the trips. The pocket kings supply the pair in the full house.'],
  ['TdTh','Tc7c4s8c','Which draw completed on the turn?','Two clubs in hand','Two spades in hand','Jack-queen straight','Ace-five wheel','Three community clubs plus two hole-card clubs make a flush. A set is now behind that hand.'],
  ['5h4s','AcKdQhJsTc','Which showdown result is guaranteed heads up?','Split pot','Your opponent wins','You win','Depends on kickers','Broadway is on the table. No suit appears three times, so a flush cannot beat the shared straight.'],
  ['AdKd','7s7h7d7c2h','Which hole-card rank plays?','Ace only','King only','Both ranks','Neither rank','Quads use four places in the five-card hand. The highest remaining card is the ace.'],
  ['As3c','Ah9d5c9s5d','Which two pair do you play?','Aces and nines','Aces and fives','Nines and fives','Aces and threes','Choose the two highest pairs. A five supplies the kicker ahead of your three.'],
  ['KsKh','Kd3h3s3c9d','What is your final hand?','Kings full of threes','Threes full of kings','Four threes','Three kings','When you can form two sets, use the higher set as trips and two of the lower rank as the pair.'],
  ['Ac6h','2s3s4s5s9c','Which single card makes a six-high straight flush?','Six of spades','Ace of spades','King of spades','Six of clubs','A six completes the six-high straight flush. The suited ace makes a lower wheel straight flush.'],
  ['QdJh','8s9sTsJsQs','Which card can improve on the board?','King of spades','Ace of spades','Seven of spades','King of clubs','The king extends the straight flush to king high. The ace alone leaves a gap at the king.'],
];

const streetByLength = { 6: 'flop', 8: 'turn', 10: 'river' };
const group = (mode, list, convert = row => row) => list.map((items, i) => {
  const entry = convert(items);
  return { mode, id: mode + '-' + (i + 1), street: streetByLength[entry.board?.length] || 'preflop', ...entry };
});
const facing = ([hand, board, value, loose, note]) => ({ hand, board, value, loose, note, decision: 'facing' });
const leading = ([hand, board, range, plan, note]) => ({ hand, board, range, plan, note, decision: 'leading' });

export const CATALOG = [
  ...group('preflop', starts, ([key, note]) => ({ key, note })),
  ...group('equity', matchups, ([hand, other, board, range, note]) => ({ hand, other, board, range, note })),
  ...group('odds', prices, ([hand, board, fraction, note]) => ({ hand, board, fraction, note })),
  ...group('river', [...bluffCatchers.map(facing), ...riverLeads.map(leading)]),
  ...group('sizing', sizes, ([hand, board, plan, fraction, note]) => ({ hand, board, plan, fraction, note, decision: 'leading' })),
  ...group('ranges', reads, ([hand, board, query, keys, note]) => ({ hand, board, query, keys, note })),
  ...group('exploit', [...exploitFacing.map(facing), ...exploitLeads.map(leading)]),
  ...group('texture', textures, ([hand, board, question, ...parts]) => ({ hand, board, question, choices: parts.slice(0, -1), note: parts.at(-1) })),
];
