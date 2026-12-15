#include "hisaab/lexicon.hpp"

#include "hisaab/text.hpp"

namespace hisaab {
namespace {

struct Row {
    const char* words;  // alternatives separated by '|'; a phrase is words separated by spaces
    Role role;
    std::int32_t value;
};

constexpr std::int32_t C(Cue c) { return static_cast<std::int32_t>(c); }
constexpr std::int32_t P(Post p) { return static_cast<std::int32_t>(p); }
constexpr std::int32_t M(Method m) { return static_cast<std::int32_t>(m); }
constexpr std::int32_t D(DateWordKind d) { return static_cast<std::int32_t>(d); }

// Hindi numbers 1..99 are irregular (21 is "ikkis", not "bees ek"), so every one is listed, in Hinglish
// spellings people actually type and in Devanagari. Index = value.
constexpr const char* kHindiLatin[100] = {
    "",
    "ek", "do|doh", "teen|tin", "char|chaar", "paanch|panch|paach", "chhe|chhah|chah|chheh", "saat|sat",
    "aath|ath", "nau", "das|dus",
    "gyarah|gyara|gyaarah|gyaara", "barah|bara|baarah|baara", "terah|tera", "chaudah|chauda|chodah",
    "pandrah|pandra|pandhra", "solah|sola", "satrah|satra", "atharah|athara|attharah", "unnis|unees|unnees",
    "bees|bis",
    "ikkis|ikkees", "baais|bais|baees", "teis|teyis|teees", "chaubis|chaubees|chobis", "pachchis|pachis|pachees",
    "chhabbis|chabbis|chhabbees", "sattais|sattaees|satais", "atthais|athais|atthaees", "untees|untis",
    "tees|tis",
    "ikattis|iktees|ikatees|ikatis", "battis|battees", "taintis|tetis|taintees", "chautis|chontis|chautees",
    "paintis|paintees|pentis", "chhattis|chattis|chhattees", "saintis|saintees|sentis", "adtis|adtees|artis",
    "untalis|untaalis|unchalis", "chalis|chaalis",
    "iktalis|iktaalis", "bayalis|bayaalis|beyalis", "taintalis|tentalis", "chavalis|chauvalis|chawalis",
    "paintalis|pentalis|paintaalis", "chhiyalis|chiyalis|chhiyaalis", "saintalis|sentalis", "adtalis|artalis",
    "unchas|unchaas", "pachas|pachaas",
    "ikyavan|ikyaavan|ikkyavan", "bavan|baavan", "tirepan|tirpan", "chauvan|chauwan", "pachpan", "chhappan|chappan",
    "sattavan|sattawan", "atthavan|athavan|atthawan", "unsath|unsaath", "saath|sath",
    "iksath|iksaath", "basath|baasath", "tiresath|tirsath", "chaunsath|chausath", "painsath|pensath",
    "chhiyasath|chiyasath", "sadsath|sarsath", "adsath|arsath", "unhattar|unhatar", "sattar|satar",
    "ikhattar|ikhatar", "bahattar|bahatar", "tihattar", "chauhattar|chohattar", "pachhattar|pachattar|pichhattar",
    "chhihattar|chihattar", "sathattar|satattar", "athattar|atthattar", "unasi|unyasi|unaasi", "assi|asi",
    "ikyasi|ikyaasi", "bayasi|beyasi", "tirasi|tiraasi", "chaurasi|chauraasi", "pachasi|pachaasi",
    "chhiyasi|chiyasi", "sattasi|sattaasi", "atthasi|athasi", "navasi|nawasi", "nabbe|nabe",
    "ikyanve|ikyaanve", "baanve|banve", "tiranve|tiraanve", "chauranve", "pachanve|pachaanve",
    "chhiyanve|chiyanve", "sattanve", "atthanve|athanve", "ninyanve|ninyaanve|niniyanve",
};

constexpr const char* kHindiDeva[100] = {
    "",
    "एक", "दो", "तीन", "चार", "पाँच|पांच", "छह|छः|छे", "सात", "आठ", "नौ", "दस",
    "ग्यारह", "बारह", "तेरह", "चौदह", "पंद्रह|पन्द्रह", "सोलह", "सत्रह", "अठारह", "उन्नीस", "बीस",
    "इक्कीस", "बाईस", "तेईस", "चौबीस", "पच्चीस", "छब्बीस", "सत्ताईस", "अट्ठाईस", "उनतीस", "तीस",
    "इकतीस", "बत्तीस", "तैंतीस", "चौंतीस", "पैंतीस", "छत्तीस", "सैंतीस", "अड़तीस", "उनतालीस", "चालीस",
    "इकतालीस", "बयालीस", "तैंतालीस", "चवालीस|चौवालीस", "पैंतालीस", "छियालीस", "सैंतालीस", "अड़तालीस", "उनचास", "पचास",
    "इक्यावन", "बावन", "तिरेपन|तिरपन", "चौवन", "पचपन", "छप्पन", "सत्तावन", "अट्ठावन", "उनसठ", "साठ",
    "इकसठ", "बासठ", "तिरेसठ|तिरसठ", "चौंसठ", "पैंसठ", "छियासठ", "सड़सठ", "अड़सठ", "उनहत्तर", "सत्तर",
    "इकहत्तर", "बहत्तर", "तिहत्तर", "चौहत्तर", "पचहत्तर", "छिहत्तर", "सतहत्तर", "अठहत्तर", "उन्यासी|उनासी", "अस्सी",
    "इक्यासी", "बयासी", "तिरासी", "चौरासी", "पचासी", "छियासी", "सत्तासी", "अट्ठासी", "नवासी", "नब्बे",
    "इक्यानवे", "बानवे", "तिरानवे", "चौरानवे", "पचानवे", "छियानवे", "सत्तानवे", "अट्ठानवे", "निन्यानवे",
};

constexpr const char* kEnglish[20] = {
    "",      "one",     "two",      "three",    "four",    "five",    "six",       "seven",     "eight",    "nine",
    "ten",   "eleven",  "twelve",   "thirteen", "fourteen", "fifteen", "sixteen",  "seventeen", "eighteen", "nineteen",
};
constexpr const char* kEnglishTens[10] = {
    "", "", "twenty", "thirty", "forty|fourty", "fifty", "sixty", "seventy", "eighty", "ninety",
};

// Words that are numbers but also ordinary words: never an amount unless a multiplier or currency is next to
// them ("do" = 2 or "do", "saath" = 60 or "with", "ek chai" = a tea).
constexpr const char* kAmbiguousNumbers = "ek|do|doh|teen|tin|char|saat|sat|saath|sath|nau|tera|one|ten";

const Row kRows[] = {
    // ---- amounts
    {"hundred|hundreds|sau|सौ", Role::Multiplier, 100},
    {"thousand|thousands|hazaar|hazar|hajar|hajaar|hzar|tausand|हजार|हज़ार", Role::Multiplier, 1000},
    {"lakh|lakhs|lac|lacs|laakh|lakh rupees|लाख", Role::Multiplier, 100000},
    {"crore|crores|karod|karor|करोड़|करोड", Role::Multiplier, 10000000},
    {"k", Role::CountedMultiplier, 1000},
    {"cr", Role::CountedMultiplier, 10000000},
    {"saade|sade|saadhe|sadhe|साढ़े|साढे", Role::Modifier, 2},
    {"sava|sawa|savaa|sawaa|सवा", Role::Modifier, 1},
    {"paune|pone|paun|पौने", Role::Modifier, -1},
    {"dedh|dhedh|derh|डेढ़|डेढ", Role::Quarters, 6},
    {"dhai|dhaai|adhai|adhaai|ढाई", Role::Quarters, 10},
    {"rs|rupees|rupee|rupay|rupaye|rupaiye|rupiya|rupiye|rupye|rupya|inr|bucks|रुपये|रुपए|रुपया|रु|रूपये|रूपए",
     Role::Currency, 0},

    // ---- dates
    {"aaj|aj|today|now|abhi|just now|आज|अभी", Role::DateWord, D(DateWordKind::Today)},
    {"kal|kl|कल", Role::DateWord, D(DateWordKind::Kal)},
    {"parso|parson|parsoon|परसों|परसो", Role::DateWord, D(DateWordKind::Parso)},
    {"yesterday|ystrday|yday", Role::DateWord, D(DateWordKind::Yesterday)},
    {"tomorrow|tmrw|tmr|tommorow|tomorow|tommorrow", Role::DateWord, D(DateWordKind::Tomorrow)},
    {"day before yesterday", Role::DateWord, D(DateWordKind::DayBeforeYesterday)},
    {"day after tomorrow", Role::DateWord, D(DateWordKind::DayAfterTomorrow)},
    {"tarikh|tareekh|tarik|tareek|tarekh|date|तारीख|तारीक", Role::DateMarker, 0},
    {"th|st|nd|rd", Role::DateMarker, 1},
    {"jan|january|janvari|janwari|जनवरी", Role::Month, 1},
    {"feb|february|farvari|farwari|fervari|फरवरी", Role::Month, 2},
    {"mar|march|मार्च", Role::Month, 3},
    {"apr|april|aprail|अप्रैल", Role::Month, 4},
    {"may|mai|मई", Role::Month, 5},
    {"jun|june|joon|जून", Role::Month, 6},
    {"jul|july|julai|जुलाई", Role::Month, 7},
    {"aug|august|agast|अगस्त", Role::Month, 8},
    {"sep|sept|september|sitambar|सितंबर|सितम्बर", Role::Month, 9},
    {"oct|october|aktubar|अक्टूबर", Role::Month, 10},
    {"nov|november|navambar|नवंबर|नवम्बर", Role::Month, 11},
    {"dec|december|disambar|दिसंबर|दिसम्बर", Role::Month, 12},
    {"monday|mon|somvar|somvaar|somwar|सोमवार", Role::Weekday, 0},
    {"tuesday|tue|tues|mangalvar|mangalwar|मंगलवार", Role::Weekday, 1},
    {"wednesday|wed|budhvar|budhwar|बुधवार", Role::Weekday, 2},
    {"thursday|thu|thurs|guruvar|guruwar|brihaspativar|veervar|गुरुवार|बृहस्पतिवार", Role::Weekday, 3},
    {"friday|fri|shukravar|shukrawar|शुक्रवार", Role::Weekday, 4},
    {"saturday|shanivar|shaniwar|शनिवार", Role::Weekday, 5},
    {"sunday|sun|ravivar|raviwar|itvar|itwar|itwaar|रविवार|इतवार", Role::Weekday, 6},
    {"next|agle|agla|agli|coming|aane wale|aane wala|अगले|अगला|अगली", Role::Next, 0},
    {"last|pichhle|pichle|pichla|pichhla|previous|पिछले|पिछला", Role::Last, 0},
    {"ago|pehle|pahle|pehele|पहले", Role::Ago, 0},
    {"baad|later|after|बाद", Role::After, 0},
    {"in", Role::In, 0},
    {"din|days|day|दिन", Role::DayUnit, 0},

    // ---- what happened
    {"spent|spend|spending|kharch|kharcha|kharche|kharchi|kharach|kharchaa|expense|expenses|खर्च|खर्चा|खर्चे",
     Role::Cue, C(Cue::Spent)},
    {"gave|give|given|diya|diye|di|dia|de diya|de diye|dediya|dediye|de di|bheja|bheje|bheji|sent|send|transfer|"
     "transferred|दिया|दिए|दिये|दी|भेजे|भेजा|भेजी",
     Role::Cue, C(Cue::Gave)},
    {"paid|pay|payed|payment|chukaya|chukaye|chukta|bhara|bhare|bhari|bhar diya|bhar diye|bhar di|भरा|भरे|भरी|चुकाया",
     Role::Cue, C(Cue::Paid)},
    {"took|take|taken|liya|liye|li|lia|le liya|le liye|लिया|लिए|लिये|ली|bought|buy|kharida|kharide|kharidi|"
     "purchased|purchase|खरीदा|खरीदे|खरीदी",
     Role::Cue, C(Cue::Took)},
    {"received|receive|recieved|got|get|mila|mile|mili|milaa|aaya|aaye|aayi|aai|aya|ayi|aye|credited|मिला|मिले|मिली|"
     "आया|आए|आई|आये",
     Role::Cue, C(Cue::Received)},
    {"dena|dene|deni|देना|देने|देनी", Role::Cue, C(Cue::ToGive)},
    {"lena|lene|leni|लेना|लेने|लेनी", Role::Cue, C(Cue::ToTake)},
    {"owe", Role::Cue, C(Cue::Owe)},
    {"owes", Role::Cue, C(Cue::Owes)},
    {"udhaar|udhar|udhaari|udhari|loan|lent|lend|borrowed|borrow|उधार", Role::Cue, C(Cue::Loan)},
    {"lent|lend", Role::Cue, C(Cue::Gave)},
    {"borrowed|borrow", Role::Cue, C(Cue::Took)},
    {"wapas|vapas|waapas|vaapas|back|return|returned|returns|lautaya|lautaye|lauta|lautai|वापस|लौटाए|लौटाया",
     Role::Cue, C(Cue::Return)},
    {"paid back|pay back|payback", Role::Cue, C(Cue::Return)},
    {"paid back|pay back|payback", Role::Cue, C(Cue::Paid)},
    {"bill|bills|statement|बिल", Role::Cue, C(Cue::Bill)},
    {"due|baki|baaki|bakaya|pending|outstanding|bharna|bharni|bharne|बाकी|भरना", Role::Cue, C(Cue::Due)},
    {"need|needs|need to|have to|has to|must|will|karna|karni|karne|hoga|hogi|honge|chahiye|करना|होगा|चाहिए",
     Role::Cue, C(Cue::Must)},
    {"remind|reminder|yaad|याद", Role::Cue, C(Cue::Remind)},
    {"withdraw|withdrew|withdrawn|withdrawal|nikale|nikala|nikali|nikaale|nikaala|atm|निकाले|निकाला", Role::Cue,
     C(Cue::Withdraw)},
    {"me|mujhe|muje|mujhko|मुझे", Role::Cue, C(Cue::Me)},
    {"afford|affordable|le sakta|le sakti|kharid sakta|kharid sakti", Role::Cue, C(Cue::Afford)},

    // ---- little words
    {"ko|को", Role::Post, P(Post::Ko)},
    {"se|से", Role::Post, P(Post::Se)},
    {"ne|ने", Role::Post, P(Post::Ne)},
    {"ka|ke|ki|kaa|का|के|की", Role::Post, P(Post::Ka)},
    {"k", Role::Post, P(Post::Ka)},
    {"pe|par|pr|पे|पर", Role::Post, P(Post::Pe)},
    {"mein|me|mai|main|में|मे", Role::Post, P(Post::Me)},
    {"to", Role::Post, P(Post::To)},
    {"from|frm", Role::Post, P(Post::From)},
    {"for", Role::Post, P(Post::For)},
    {"on", Role::Post, P(Post::On)},
    {"at", Role::Post, P(Post::At)},
    {"by", Role::Post, P(Post::By)},
    {"with|via|using|through|thru", Role::Post, P(Post::With)},
    {"tak|till|until|upto|तक", Role::Post, P(Post::Tak)},
    {"and|aur|n|or|और", Role::And, 0},
    {"kitna|kitne|kitni|how|what|when|which|who|whom|where|why|kab|kya|kaun|kisko|kisne|kise|kahan|kaha|show|"
     "batao|bata|dikhao|dikha|कितना|कितने|कितनी|कब|क्या|कौन|किसको|कहाँ|कहां|बताओ|दिखाओ",
     Role::Question, 0},
    {"compare|comparison|versus|vs|average|avg|balance|total|summary|spending|tulna|mukabla|mukable|bacha|bache|bachi|"
     "औसत|तुलना|मुकाबले|बैलेंस|बचा|बचे",
     Role::AskWord, 0},
    {"i|my|mine|mera|meri|mere|maine|mene|hum|humne|we|our|hamara|the|a|an|of|is|was|were|are|am|be|been|hai|hain|"
     "h|he|hy|tha|thi|thhe|kiya|kiye|kia|kar|kara|karke|krke|kr|ho|hua|hue|hui|gaya|gaye|gayi|gya|gye|gyi|wala|"
     "wale|wali|vala|vale|vali|only|just|bas|sirf|some|kuch|thoda|ji|bhi|toh|na|ab|yeh|ye|wo|woh|us|un|iss|"
     "lekin|but|so|then|phir|fir|please|pls|plz|ok|okay|money|paisa|paise|paisay|amount|it|this|that|usme|isme|jisme|jo|jis|"
     "went|go|going|came|subah|savere|dopahar|shaam|sham|raat|morning|evening|night|afternoon|tonight|paas|"
     "pi|piya|piyi|piye|khaya|khaye|khayi|khaaya|mangaya|mangayi|mangaye|mangwaya|mangwayi|mangwaye|dalwaya|"
     "dalwayi|dalwaye|dalaya|bharwaya|bharvaya|bharwayi|karwaya|karaya|renew|renewed|"
     "मैंने|मैं|मेरा|मेरी|मेरे|है|हैं|था|थी|थे|किया|किए|किये|कर|हुआ|हुए|गया|गए|गई|भी|तो|ये|वो|पैसे",
     Role::Stop, 0},

    // ---- the person just named: "Rohan ko 2000 diye aur usne 500 wapas kiye"
    {"usko|use|unko|unhe|unhein|isko|inko|him|उसको|उसे|उनको|उन्हें", Role::Pronoun, 1},
    {"usse|unse|usase|उससे|उनसे", Role::Pronoun, 2},
    {"usne|unhone|unhon ne|isne|inhone|उसने|उन्होंने", Role::Pronoun, 3},
    {"uska|uski|uske|unka|unki|unke|उसका|उसकी|उसके|उनका|उनकी|उनके", Role::Pronoun, 4},
    // ---- counts of something else: "7 baje", "3 kg", "12 months"
    {"baje|bje|am|pm|oclock|o clock|ghante|ghanta|hours|hour|hrs|hr|minutes|minute|mins|min|kg|kilo|kgs|gram|grams|gm|"
     "gms|litre|litres|liter|liters|ltr|ml|km|kms|months|month|mahine|mahina|saal|years|year|yrs|weeks|week|hafte|"
     "piece|pieces|pcs|pc|plate|plates|cup|cups|glass|packet|packets|dozen|darjan|baar|times|log|people|persons|"
     "बजे|किलो|लीटर|महीने|साल|घंटे|बार|लोग",
     Role::Measure, 0},

    // ---- people and how money moved
    {"mummy|mumma|mom|mother|maa|mammi|papa|dad|father|pitaji|bhai|bhaiya|bro|brother|didi|sister|sis|behen|bahan|"
     "wife|biwi|husband|pati|beta|beti|son|daughter|chacha|chachi|mama|mami|nana|nani|dada|dadi|uncle|aunty|aunti|"
     "dost|friend|yaar|boss|मम्मी|पापा|भाई|दीदी|दोस्त|माँ|मां|बहन|बेटा|बेटी",
     Role::Relation, 0},
    {"cash|nakad|naqad|nagad|कैश|नकद", Role::Method, M(Method::Cash)},
    {"upi|gpay|google pay|phonepe|phone pe|paytm|bhim|यूपीआई", Role::Method, M(Method::Upi)},
    {"card|कार्ड", Role::Method, M(Method::Card)},
    {"credit card|cc", Role::Method, M(Method::CreditCard)},
    {"debit card|atm card", Role::Method, M(Method::DebitCard)},
    {"bank|account|acc|netbanking|net banking|neft|imps|rtgs|बैंक", Role::Method, M(Method::Bank)},

    // ---- categories (index into kCategories)
    {"chai|tea|coffee|nashta|breakfast|lunch|dinner|khana|khaana|meal|meals|snacks|snack|samosa|samose|pizza|burger|"
     "biryani|maggi|momos|momo|dosa|idli|paratha|parantha|thali|restaurant|cafe|canteen|mess|tiffin|swiggy|zomato|"
     "dominos|mcdonalds|mcd|kfc|starbucks|juice|lassi|icecream|ice cream|mithai|sweets|cake|chaat|pani puri|"
     "golgappe|vada pav|sandwich|food|uber eats|dhaba|popcorn|cold drink|cold drinks|soft drink|drink|drinks|coke|"
     "pepsi|sprite|thums up|soda|chips|namkeen|biscuit|biscuits|chocolate|fries|noodles|chowmein|roll|rolls|"
     "shawarma|kachori|jalebi|poha|upma|bhature|chole bhature|rajma|pav bhaji|bhel|kulfi|shake|milkshake|"
     "brunch|चाय|कॉफी|नाश्ता|खाना|समोसा|समोसे|लंच|डिनर|जूस|मिठाई|पिज्जा|"
     "बिरयानी|चाट|ढाबा",
     Role::Category, 0},
    {"sabzi|sabji|subzi|vegetables|veggies|fruits|fruit|phal|grocery|groceries|kirana|ration|milk|doodh|dudh|dahi|"
     "curd|paneer|eggs|egg|anda|ande|bread|atta|aata|chawal|rice|dal|daal|oil|cheeni|sugar|blinkit|zepto|bigbasket|"
     "instamart|dmart|jiomart|aloo|pyaz|pyaaz|tamatar|onion|onions|potato|potatoes|tomato|tomatoes|bhindi|gobhi|"
     "palak|dhaniya|mirchi|adrak|lehsun|garlic|ginger|nimbu|lemon|kela|kele|banana|bananas|aam|mango|santra|"
     "angoor|grapes|papita|tarbooz|सब्जी|दूध|राशन|अंडे|अंडा|फल|किराना|आटा|चावल|दाल|तेल|चीनी|दही|ब्रेड",
     Role::Category, 1},
    {"rapido|uber|ola|auto|rickshaw|riksha|cab|taxi|metro|bus|train|irctc|flight|toll|parking|travel|redbus|"
     "namma yatri|bike taxi|hotel|oyo|airbnb|trip|holiday|vacation|tour|ticket|tickets|ऑटो|मेट्रो|बस|ट्रेन|कैब|टैक्सी|रिक्शा|ओला|उबर|रैपिडो",
     Role::Category, 2},
    {"petrol|diesel|cng|fuel|petrol pump|पेट्रोल|डीजल|डीज़ल", Role::Category, 3},
    {"amazon|flipkart|myntra|ajio|meesho|clothes|kapde|kapda|shirt|tshirt|t shirt|jeans|shoes|joote|jute|chappal|"
     "shopping|mall|bag|watch|ghadi|electronics|headphones|earphones|headphone|earphone|jacket|hoodie|sweater|"
     "sweatshirt|kurta|kurti|saree|sari|dress|trousers|pant|pants|shorts|socks|belt|wallet|perfume|"
     "sunglasses|laptop|charger|cable|phone cover|mobile cover|furniture|decor|patake|pataka|crackers|"
     "firecrackers|toys|toy|stationery|कपड़े|कपडे|जूते|चप्पल|शॉपिंग",
     Role::Category, 4},
    {"electricity|bijli|light bill|water bill|pani bill|pani ka bill|gas|cylinder|lpg|wifi|internet|broadband|"
     "recharge|mobile recharge|phone recharge|phone bill|postpaid|dth|jio|airtel|bsnl|maintenance|maid|bai|"
     "kaamwali|kaamwaali|kamwali|cook|dhobi|laundry|istri|istree|newspaper|akhbar|akhbaar|society|बिजली|रिचार्ज|गैस|सिलेंडर|"
     "इंटरनेट|वाईफाई",
     Role::Category, 5},
    {"rent|kiraya|kiraaya|pg|hostel|किराया|रेंट", Role::Category, 6},
    {"medicine|medicines|dawai|dawa|dava|davai|doctor|hospital|clinic|pharmacy|chemist|medical|lab test|checkup|gym|"
     "apollo|pharmeasy|netmeds|protein|supplement|supplements|vitamins|dentist|physio|physiotherapy|yoga|"
     "tablet|tablets|दवाई|दवा|डॉक्टर|अस्पताल",
     Role::Category, 7},
    {"movie|movies|film|cinema|netflix|prime video|hotstar|spotify|youtube premium|bookmyshow|pvr|inox|game|games|"
     "party|concert|outing|फिल्म|मूवी|सिनेमा",
     Role::Category, 8},
    {"books|book|kitab|kitaab|course|fees|fee|tuition|coaching|school|college|udemy|exam|किताब|किताबें|फीस|कोचिंग|ट्यूशन",
     Role::Category, 9},
    {"salon|haircut|parlour|parlor|spa|cosmetics|makeup|shampoo|nykaa|पार्लर|सैलून", Role::Category, 10},
    {"gift|gifts|tohfa|present|shagun|donation|daan|charity|तोहफा|गिफ्ट|शगुन|दान", Role::Category, 11},
    {"emi|kist|installment|instalment|ईएमआई|किस्त", Role::Category, 12},
    {"insurance|premium|lic|bima|बीमा", Role::Category, 13},
    {"sip|mutual fund|mutual funds|stocks|shares|fd|rd|gold|investment|invest|zerodha|groww", Role::Category, 14},
    {"salary|tankhwah|tankhah|tankha|pagar|stipend|वेतन|तनख्वाह|सैलरी|पगार", Role::Category, 16},
    {"refund|refunded|रिफंड", Role::Category, 17},
    {"cashback|cash back", Role::Category, 18},
    {"interest|byaj|byaaj|ब्याज", Role::Category, 19},
    {"bonus|incentive|freelance|commission|income|kamai|कमाई", Role::Category, 20},
};

std::vector<std::string> split(std::string_view s, char sep) {
    std::vector<std::string> out;
    std::size_t start = 0;
    for (std::size_t i = 0; i <= s.size(); ++i)
        if (i == s.size() || s[i] == sep) {
            if (i > start) out.emplace_back(s.substr(start, i - start));
            start = i + 1;
        }
    return out;
}

}  // namespace

int category_index(std::string_view id) {
    for (std::size_t i = 0; i < std::size(kCategories); ++i)
        if (id == kCategories[i].id) return static_cast<int>(i);
    return -1;
}

std::optional<bool> category_income(std::string_view id) {
    if (const int i = category_index(id); i >= 0) return kCategories[i].income;
    if (id.size() < 3 || id.size() > 66 || id[1] != ':' || (id[0] != 'e' && id[0] != 'i')) return std::nullopt;
    for (const char c : id.substr(2))
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_'))
            return std::nullopt;
    return id[0] == 'i';
}

const Lexicon& Lexicon::builtin() {
    static const Lexicon lex;  // built once, thread-safe (C++11 static initialisation)
    return lex;
}

Lexicon::Lexicon() {
    const std::vector<std::string> ambiguous = split(kAmbiguousNumbers, '|');
    std::vector<std::pair<std::string, int>> numbers;  // key → value, to catch two spellings colliding
    auto add = [&](std::string_view alternatives, LexValue v) {
        for (const std::string& alt : split(alternatives, '|')) {
            std::vector<std::string> keys;
            for (const std::string& w : split(alt, ' ')) keys.push_back(lookup_key(normalise_word(w)));
            LexValue value = v;
            if (v.role == Role::Number)
                for (const std::string& a : ambiguous)
                    if (alt == a) value.ambiguous_number = true;
            if (v.role == Role::Number && keys.size() == 1) {
                for (const auto& [k, n] : numbers)
                    if (k == keys[0] && n != v.value) ++number_conflicts;
                numbers.emplace_back(keys[0], v.value);
            }
            phrases.insert(keys, value);
            ++entries;
            // Typo matching only for category words long enough that one wrong letter still leaves them
            // recognisable, and only for Latin script (Devanagari typing comes from a keyboard with no typos
            // of that kind, or from dictation).
            if (v.role == Role::Category && keys.size() == 1 && keys[0].size() >= 4 &&
                static_cast<unsigned char>(keys[0][0]) < 0x80) {
                fuzzy.insert(to_u32(keys[0]), static_cast<std::uint32_t>(fuzzy_words.size()));
                fuzzy_words.emplace_back(keys[0], v.value);
            }
        }
    };
    for (int n = 1; n < 100; ++n) {
        add(kHindiLatin[n], {Role::Number, n});
        add(kHindiDeva[n], {Role::Number, n});
    }
    for (int n = 1; n < 20; ++n) add(kEnglish[n], {Role::Number, n});
    for (int t = 2; t < 10; ++t) add(kEnglishTens[t], {Role::Number, t * 10});
    for (const Row& r : kRows) add(r.words, {r.role, r.value});
}

}  // namespace hisaab
