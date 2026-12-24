// The public legal pages and the two texts people accept. They live on the server so that the
// text shown, the text hashed and the text stored as proof are one and the same.
// Change the wording: also raise the version in config.js (partnerTermsVersion or consentNoticeVersion).
//
// NOT YET READ BY A LAWYER. Staff see this under Privacy, Legal pages. When a lawyer has approved a
// page, write who and when in REVIEWED below; the public pages never mention it.
import { config, policy } from './config.js';
import { sha256 } from './lib/crypto.js';

export const REVIEWED = {}; // for example { privacy: 'Name of the lawyer, 5 Jan 2027' }

const c = config.company;
const NAME = c.name;
const some = (...lines) => lines.filter(Boolean);
const domain = c.website?.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const contact = [c.phone, c.email].filter(Boolean).join(' or ');
const reach = contact || 'the contact details at the bottom of this page';
const DATA_LINK = `${config.appUrl}/your-data`;
const p = policy.privacy;

const PAGES = {
  safety: {
    en: {
      title: 'TeamLink never asks candidates for money',
      sections: [[null, some(
        `${NAME} never charges candidates any fee, deposit or "registration / training" amount at any stage.`,
        'No partner, recruiter or referrer is authorised to collect money in our name.',
        domain ? `We communicate only from ${domain} and the numbers listed on this page.` : 'We communicate only from the contact details listed on this page.',
        `If anyone asks you to pay, do not pay; report it to ${c.email ?? 'us'} and at cybercrime.gov.in or 1930.`,
      )]],
    },
    te: {
      title: 'TeamLink క్యాండిడేట్ల నుంచి ఎప్పుడూ డబ్బు అడగదు',
      sections: [[null, some(
        `${NAME} ఏ దశలోనూ క్యాండిడేట్ల నుంచి ఫీజు, డిపాజిట్, "రిజిస్ట్రేషన్ / ట్రైనింగ్" పేరుతో ఏ మొత్తమూ తీసుకోదు.`,
        'మా పేరుతో డబ్బు వసూలు చేయడానికి ఏ పార్ట్‌నర్‌కు, రిక్రూటర్‌కు, రెఫరర్‌కు అధికారం లేదు.',
        domain ? `మేము ${domain} నుంచి, ఈ పేజీలో ఉన్న నంబర్ల నుంచి మాత్రమే సంప్రదిస్తాము.` : 'ఈ పేజీలో ఉన్న వివరాల నుంచి మాత్రమే మేము సంప్రదిస్తాము.',
        `ఎవరైనా డబ్బు అడిగితే చెల్లించకండి; ${c.email ? `${c.email} కు` : 'మాకు'}, cybercrime.gov.in లేదా 1930 కు ఫిర్యాదు చేయండి.`,
      )]],
    },
    hi: {
      title: 'TeamLink उम्मीदवारों से कभी पैसे नहीं माँगता',
      sections: [[null, some(
        `${NAME} किसी भी चरण में उम्मीदवारों से कोई फ़ीस, डिपॉज़िट या "रजिस्ट्रेशन / ट्रेनिंग" राशि नहीं लेता।`,
        'किसी भी पार्टनर, रिक्रूटर या रेफ़रर को हमारे नाम पर पैसे लेने का अधिकार नहीं है।',
        domain ? `हम केवल ${domain} और इस पेज पर दिए गए नंबरों से संपर्क करते हैं।` : 'हम केवल इस पेज पर दिए गए संपर्क विवरण से संपर्क करते हैं।',
        `अगर कोई पैसे माँगे, तो न दें; ${c.email ? `${c.email} पर` : 'हमें'} और cybercrime.gov.in या 1930 पर शिकायत करें।`,
      )]],
    },
  },

  earnings: {
    en: { title: 'About the amounts we show', sections: [[null, [
      'Figures shown are illustrations based on stated assumptions, not a promise of income.',
      'Commission is earned only when a referred client or candidate results in a completed placement, the replacement period has passed and TeamLink has received the client\'s payment.',
      'Many participants earn nothing.', 'There is no joining fee and no payment for enrolling other participants.', 'Taxes are deducted as applicable.',
    ]]] },
    te: { title: 'మేము చూపే మొత్తాల గురించి', sections: [[null, [
      'చూపిన అంకెలు పేర్కొన్న అంచనాల ఆధారంగా ఇచ్చిన ఉదాహరణలు మాత్రమే; ఆదాయానికి హామీ కాదు.',
      'రెఫర్ చేసిన క్లయింట్ లేదా క్యాండిడేట్ ద్వారా ప్లేస్‌మెంట్ పూర్తయి, రీప్లేస్‌మెంట్ కాలం ముగిసి, క్లయింట్ చెల్లింపు TeamLink కు అందిన తర్వాతే కమిషన్ వస్తుంది.',
      'చాలామందికి ఏమీ రాకపోవచ్చు.', 'చేరిక ఫీజు లేదు; ఇతరులను చేర్చినందుకు ఏ చెల్లింపూ లేదు.', 'వర్తించే పన్నులు మినహాయిస్తాము.',
    ]]] },
    hi: { title: 'दिखाई गई रकम के बारे में', sections: [[null, [
      'दिखाए गए आँकड़े बताई गई मान्यताओं पर आधारित उदाहरण हैं, आमदनी का वादा नहीं।',
      'कमीशन तभी मिलता है जब रेफ़र किए गए क्लाइंट या उम्मीदवार से प्लेसमेंट पूरा हो, रिप्लेसमेंट अवधि बीत जाए और TeamLink को क्लाइंट का भुगतान मिल जाए।',
      'कई लोग कुछ नहीं कमाते।', 'जुड़ने की कोई फ़ीस नहीं है और दूसरों को जोड़ने के लिए कोई भुगतान नहीं है।', 'लागू टैक्स काटा जाता है।',
    ]]] },
  },

  privacy: { en: { title: 'Privacy notice', sections: [
    [null, [`This notice says what ${NAME} does with your personal details in this portal. It is separate from our other terms.`]],
    ['What we keep', [
      'Candidates: name, phone, email, date of birth, city, experience, council registration number, resume, and how your applications went. If you join a company: the joining date, yearly pay and proof of joining.',
      'Partners: name, phone, email, date of birth, city, photo, PAN, GSTIN, bank account, your referrals and your payments.',
      'People at companies: name, work phone and email.',
      'For safety: the internet address and browser used to sign in or to accept something, and a record of changes made in the portal.',
    ]],
    ['Why we use it', [
      'Candidates: only to assess you for jobs and to share your profile with hiring companies for roles you approve. A partner may give us your details first; we ask for your consent before we use them for a job.',
      'Partners: to check who you are, to credit your referrals, to pay you and to deduct tax.', 'To prevent fraud and to keep the records the law asks for.',
    ]],
    ['Who receives it', [
      'Companies that are hiring, for the roles you approved.', 'The partner who referred you sees your name and the progress of your application.', 'Our bank and the tax department, for payments to partners.', 'We do not sell personal details.',
    ]],
    ['How long we keep it', [
      `Resumes: ${p.resumeDays} days after the last activity.`, `Candidates who never agreed: ${p.unansweredDays} days.`, `Other candidates: ${p.candidateDays} days after the last activity.`,
      `Payment and tax records, and partner identity records behind them: ${p.taxYears} financial years.`,
    ]],
    ['Your rights', [
      'You can withdraw consent at any time. It is as easy as giving it: use the same link, or the page below.', 'You can ask to see, correct or erase your details.', `Ask at ${DATA_LINK}. We check who you are first, then answer within ${p.requestDays} days.`,
      'When you ask us to erase, we keep only what tax and payment law needs, and remove that too when the time is over.',
      `If you are not satisfied, write to ${c.grievanceOfficer ? `our grievance officer, ${c.grievanceOfficer}` : `us at ${reach}`}. You can also complain to the Data Protection Board of India.`,
    ]],
  ] } },

  grievance: { en: { title: 'Complaints', sections: [
    [null, some(c.grievanceOfficer && `Grievance officer: ${c.grievanceOfficer}`, `Contact: ${reach}.`, c.address && `Address: ${NAME}, ${c.address}`)],
    ['How to complain', [
      'Tell us what happened, when, and the names or partner IDs you know. Attach a screenshot or receipt if you have one.', `For your personal details, use ${DATA_LINK} so that your request gets a number and a date.`,
      'Partners: raise a dispute inside the portal within 30 days, and appeal once if you disagree.', 'If someone asked you for money, do not pay. Tell us at once, and report it at cybercrime.gov.in or 1930.',
    ]],
  ] } },

  payments: { en: { title: 'Fees, payments and refunds', sections: [
    ['Candidates and partners', ['There is no fee, so there is no refund.', 'Candidates never pay TeamLink. Partners pay no joining fee and no deposit.', 'If someone took money from you in our name, it was not for TeamLink. Tell us and report it at cybercrime.gov.in or 1930.']],
    ['Companies that hire', ["Fees, replacements and credit notes follow the company's signed agreement with TeamLink.", "Pay only to the bank account printed on TeamLink's invoice. Never pay a partner, in cash or by cheque."]],
    ['Payments to partners', ['Commission is paid to a bank account in the partner\'s own name, once a month, after tax. The partner rules say when it is earned.']],
  ] } },

  use: { en: { title: 'Terms of use', sections: [[null, [
    `This portal belongs to ${NAME}. Use it only to refer people and companies, to answer about your own details, or to check a partner.`, 'Give true details, and give another person\'s details only after speaking to them.', 'Keep your password and sign-in code to yourself. You answer for what is done with your login.',
    'Do not copy lists of jobs, people or companies, try to see what belongs to others, or disturb the service.', 'A job shown here is not a promise of employment.', 'We may stop access that breaks these terms, and we will say why.', 'Partners also follow the partner rules. Indian law applies.',
  ]]] } },

  cookies: { en: { title: 'Cookies', sections: [
    [null, ['We use only cookies the portal needs. There are no advertising or tracking cookies.']],
    ['The cookies', [`Sign-in cookie: keeps you signed in, for up to ${policy.sessionHours} hours.`, 'Browser cookie (tl_device): recognises this browser again for one year, to notice one person using several accounts. It opens nothing by itself.']],
    ['Your choice', ['You can delete cookies in your browser. You will then have to sign in again.']],
  ] } },

  integrity: { en: { title: 'No bribes, no gifts', sections: [[null, [
    'No payment, gift or share of commission may be given to a client\'s employees, TeamLink\'s employees or candidates, by anyone working with us.', 'No partner or employee may take money, gifts or deposits from a candidate.', 'TeamLink pays no client partner commission for government or public sector clients.',
    'A partner or employee who breaks this is removed, unpaid commission connected with it is not paid, and we may go to the police.', `If you see it, tell us: ${reach}. We will not act against anyone who reports honestly.`,
  ]]] } },
};

const TERMS = { en: { title: 'Partner rules', sections: [
  ['Joining', ['Joining is free. There is no deposit and no payment for bringing in other partners.', 'One person has one account, with their own PAN, phone and bank account.', 'TeamLink staff, their relatives, and people who left TeamLink in the last 12 months cannot be partners. People who work for a client, and their relatives, cannot earn from that client.', 'Tell us every company where you or a close relative work. You sign this again every year.']],
  ['Candidates and companies', ["Send people only after speaking to them. A candidate becomes yours when they agree on TeamLink's own link, within 72 hours. If two partners send one person, the first agreement counts.", 'TeamLink calls every candidate. If they do not know you, the referral is cancelled.', 'People TeamLink spoke to in the last 180 days, and companies in the last 24 months, are not credited.', 'A company you introduce is protected for 90 days, and needs a client meeting within 21 days.']],
  ['Money', ['Your share is a percent of the fee the client actually pays. It is fixed when you send the candidate.', "It is paid after the client's replacement period ends, the client confirms the person is still employed, and the money is in TeamLink's bank account.", 'If the person leaves inside the replacement period, no commission is due. If the client gets money back, that part is taken from your next payment.', 'Payments go out on the 10th of the month, to a bank account in your own name, after TDS. A changed account waits 15 days.', 'All commissions on one joining together are never more than half of the fee.', 'Client partners: if TeamLink ends your agreement without a cause, you earn the level 1 share on people who join in the next 12 months, or in what is left of your first 36 months if that is shorter. If you end it, or TeamLink ends it for a cause, nothing more is earned after that day. Your rights cannot be sold or given to another person.', 'If you die, the nominee saved in your profile receives what you had earned. For a client partner, also the level 1 share for 6 more months.', 'A change of rates is announced 60 days before (30 days for recruiters), and applies only to new referrals and to companies that have not signed yet.']],
  ['Code of conduct', ["You are an Independent Referral Partner, not TeamLink's employee or agent. Do not use TeamLink's name, logo or email as your own.", "Do not quote a fee, promise a job, or accept money, cash or a cheque from anyone. Clients pay into TeamLink's bank account only.", "Never give or take money, a gift or a share with a client's staff, TeamLink's staff or a candidate.", 'Do not take clients, candidates or staff you met through TeamLink to another company. This holds for 12 months after you stop. Keep what you learn here confidential.']],
  ['If a rule is broken', ['The portal watches for misuse. TeamLink writes to you before acting, and you have 7 days to answer.', 'First a written warning. The second time you lose that commission and your account stops for 90 days. The third time the account is closed.', 'Money taken from a candidate, false documents, false consent and bribes close the account at once. Unpaid commission is lost, and your PAN, bank account and device cannot be used again. We may go to the police.', 'You can appeal once within 30 days. A person who did not make the decision answers in writing within 15 working days.']],
  ['Disputes', ['You can dispute a credit or payment decision within 30 days. We answer in writing within 7 days, and an appeal within 15 working days. After that it goes to arbitration. Only the payment in dispute waits.', 'You can report a problem at any time on the “Report a problem” page. We do not say who told us.']],
] }, te: { title: 'పార్ట్‌నర్ నియమాలు', sections: [
  ['చేరడం', ['చేరడం ఉచితం. డిపాజిట్ లేదు; ఇతర పార్ట్‌నర్లను చేర్చినందుకు ఏ చెల్లింపూ లేదు.', 'ఒక వ్యక్తికి ఒకే అకౌంట్; సొంత PAN, ఫోన్, బ్యాంక్ అకౌంట్ ఉండాలి.', 'TeamLink సిబ్బంది, వాళ్ల బంధువులు, గత 12 నెలల్లో TeamLink వదిలిన వాళ్లు పార్ట్‌నర్లు కాలేరు. క్లయింట్ దగ్గర పని చేసేవాళ్లు, వాళ్ల బంధువులు ఆ క్లయింట్‌పై సంపాదించలేరు.', 'మీరు లేదా మీ దగ్గరి బంధువు పని చేసే ప్రతి కంపెనీ గురించి మాకు చెప్పండి. దీనిపై ప్రతి సంవత్సరం మళ్లీ సంతకం చేయాలి.']],
  ['క్యాండిడేట్లు, కంపెనీలు', ['వ్యక్తితో మాట్లాడిన తర్వాతే వాళ్లను పంపండి. TeamLink సొంత లింక్‌లో 72 గంటల్లో వాళ్లు ఒప్పుకుంటేనే ఆ క్యాండిడేట్ మీ పేరున నమోదవుతారు. ఇద్దరు పార్ట్‌నర్లు ఒకే వ్యక్తిని పంపితే, మొదట ఒప్పుకున్నదే లెక్క.', 'TeamLink ప్రతి క్యాండిడేట్‌కు కాల్ చేస్తుంది. వాళ్లకు మీరు తెలియకపోతే రెఫరల్ రద్దవుతుంది.', 'గత 180 రోజుల్లో TeamLink మాట్లాడిన వ్యక్తులు, గత 24 నెలల్లో మాట్లాడిన కంపెనీలు మీ పేరున నమోదు కావు.', 'మీరు పరిచయం చేసిన కంపెనీ 90 రోజులు మీ పేరున ఉంటుంది; 21 రోజుల్లో క్లయింట్ మీటింగ్ జరగాలి.']],
  ['డబ్బు', ['క్లయింట్ నిజంగా చెల్లించిన ఫీజులో ఒక శాతం మీ వాటా. క్యాండిడేట్‌ను పంపినప్పుడే అది ఖరారవుతుంది.', 'క్లయింట్ రీప్లేస్‌మెంట్ కాలం ముగిసి, ఆ వ్యక్తి ఇంకా పని చేస్తున్నారని క్లయింట్ నిర్ధారించి, డబ్బు TeamLink బ్యాంక్ అకౌంట్‌లోకి వచ్చిన తర్వాతే చెల్లిస్తాం.', 'రీప్లేస్‌మెంట్ కాలంలోనే ఆ వ్యక్తి మానేస్తే కమిషన్ రాదు. క్లయింట్‌కు డబ్బు తిరిగి ఇస్తే, ఆ భాగాన్ని మీ తర్వాతి చెల్లింపులో తగ్గిస్తాం.', 'ప్రతి నెల 10న, TDS తగ్గించి, మీ సొంత పేరున్న బ్యాంక్ అకౌంట్‌కు చెల్లిస్తాం. అకౌంట్ మార్చితే 15 రోజులు ఆగాలి.', 'ఒక జాయినింగ్‌పై అన్ని కమిషన్లు కలిపి ఫీజులో సగాన్ని ఎప్పుడూ మించవు.', 'క్లయింట్ పార్ట్‌నర్లు: TeamLink కారణం లేకుండా మీ ఒప్పందాన్ని ముగిస్తే, తర్వాతి 12 నెలల్లో లేదా మీ మొదటి 36 నెలల్లో మిగిలిన కాలంలో (ఏది తక్కువైతే అది) చేరినవాళ్లపై లెవెల్ 1 వాటా వస్తుంది. మీరే ముగించినా, కారణంతో TeamLink ముగించినా, ఆ రోజు తర్వాత ఏమీ రాదు. మీ హక్కులను అమ్మలేరు, వేరేవాళ్లకు ఇవ్వలేరు.', 'మీరు మరణిస్తే, అప్పటివరకు మీరు సంపాదించింది మీ ప్రొఫైల్‌లోని నామినీకి వెళ్తుంది. క్లయింట్ పార్ట్‌నర్ అయితే, మరో 6 నెలలు లెవెల్ 1 వాటా కూడా వస్తుంది.', 'రేట్ల మార్పును 60 రోజుల ముందు (రిక్రూటర్లకు 30 రోజుల ముందు) చెబుతాం. అది కొత్త రెఫరల్స్‌కు, ఇంకా సంతకం చేయని కంపెనీలకు మాత్రమే వర్తిస్తుంది.']],
  ['ప్రవర్తనా నియమాలు', ['మీరు స్వతంత్ర రెఫరల్ పార్ట్‌నర్; TeamLink ఉద్యోగి లేదా ఏజెంట్ కాదు. TeamLink పేరు, లోగో, ఈమెయిల్‌ను మీవిగా వాడకండి.', 'ఫీజు చెప్పకండి, ఉద్యోగం ఇస్తామని మాట ఇవ్వకండి, ఎవరి నుంచీ డబ్బు, నగదు, చెక్ తీసుకోకండి. క్లయింట్లు TeamLink బ్యాంక్ అకౌంట్‌కే చెల్లిస్తారు.', 'క్లయింట్ సిబ్బందికి, TeamLink సిబ్బందికి, క్యాండిడేట్‌కు డబ్బు, బహుమతి, వాటా ఎప్పుడూ ఇవ్వకండి, వాళ్ల నుంచి తీసుకోకండి.', 'TeamLink ద్వారా పరిచయమైన క్లయింట్లను, క్యాండిడేట్లను, సిబ్బందిని వేరే కంపెనీకి తీసుకెళ్లకండి. మీరు ఆపేసిన తర్వాత కూడా 12 నెలలు ఇది వర్తిస్తుంది. ఇక్కడ తెలిసిన విషయాలను రహస్యంగా ఉంచండి.']],
  ['నియమం ఉల్లంఘిస్తే', ['దుర్వినియోగాన్ని పోర్టల్ గమనిస్తుంది. చర్య తీసుకునే ముందు TeamLink మీకు రాస్తుంది; సమాధానానికి మీకు 7 రోజులు ఉంటాయి.', 'మొదట రాతపూర్వక హెచ్చరిక. రెండోసారి ఆ కమిషన్ పోతుంది, మీ అకౌంట్ 90 రోజులు ఆగుతుంది. మూడోసారి అకౌంట్ మూసివేస్తాం.', 'క్యాండిడేట్ నుంచి డబ్బు తీసుకోవడం, తప్పుడు పత్రాలు, తప్పుడు అనుమతి, లంచం ఉంటే అకౌంట్‌ను వెంటనే మూసివేస్తాం. చెల్లించని కమిషన్ పోతుంది; మీ PAN, బ్యాంక్ అకౌంట్, డివైస్ మళ్లీ వాడలేరు. మేము పోలీసులను సంప్రదించవచ్చు.', '30 రోజుల్లో ఒక్కసారి అప్పీల్ చేయవచ్చు. ఆ నిర్ణయం తీసుకోని వ్యక్తి 15 పని దినాల్లో రాతపూర్వకంగా సమాధానం ఇస్తారు.']],
  ['వివాదాలు', ['క్రెడిట్ లేదా చెల్లింపు నిర్ణయంపై 30 రోజుల్లో వివాదం తెలపవచ్చు. మేము 7 రోజుల్లో, అప్పీల్‌కు 15 పని దినాల్లో రాతపూర్వకంగా సమాధానం ఇస్తాం. ఆ తర్వాత అది ఆర్బిట్రేషన్‌కు వెళ్తుంది. వివాదంలో ఉన్న చెల్లింపు మాత్రమే ఆగుతుంది.', '“సమస్య తెలియజేయండి” పేజీలో ఎప్పుడైనా సమస్య చెప్పవచ్చు. ఎవరు చెప్పారో మేము చెప్పం.']],
] }, hi: { title: 'पार्टनर नियम', sections: [
  ['जुड़ना', ['जुड़ना मुफ़्त है। कोई डिपॉज़िट नहीं है, और दूसरे पार्टनर जोड़ने के लिए कोई भुगतान नहीं है।', 'एक व्यक्ति का एक ही अकाउंट होता है, अपने PAN, फ़ोन और बैंक अकाउंट के साथ।', 'TeamLink का स्टाफ़, उनके रिश्तेदार और पिछले 12 महीनों में TeamLink छोड़ने वाले लोग पार्टनर नहीं बन सकते। क्लाइंट के यहाँ काम करने वाले और उनके रिश्तेदार उस क्लाइंट से कमा नहीं सकते।', 'हर वह कंपनी बताएँ जहाँ आप या आपके करीबी रिश्तेदार काम करते हैं। इस पर हर साल फिर साइन करना होता है।']],
  ['उम्मीदवार और कंपनियाँ', ['लोगों से बात करने के बाद ही उन्हें भेजें। उम्मीदवार आपके नाम तब दर्ज होता है जब वह TeamLink के अपने लिंक पर 72 घंटे के अंदर हाँ कहे। दो पार्टनर एक ही व्यक्ति को भेजें, तो पहली सहमति गिनी जाती है।', 'TeamLink हर उम्मीदवार को कॉल करता है। अगर वे आपको नहीं जानते, तो रेफ़रल रद्द हो जाता है।', 'जिन लोगों से TeamLink ने पिछले 180 दिनों में और जिन कंपनियों से पिछले 24 महीनों में बात की, वे आपके नाम दर्ज नहीं होते।', 'आपकी मिलवाई कंपनी 90 दिन तक आपके नाम सुरक्षित रहती है, और 21 दिनों के अंदर क्लाइंट मीटिंग ज़रूरी है।']],
  ['पैसा', ['क्लाइंट जो फ़ीस सच में देता है, उसका एक प्रतिशत आपका हिस्सा है। यह उम्मीदवार भेजते समय तय हो जाता है।', 'भुगतान तब होता है जब क्लाइंट की रिप्लेसमेंट अवधि ख़त्म हो, क्लाइंट कन्फ़र्म करे कि व्यक्ति अब भी काम कर रहा है, और पैसा TeamLink के बैंक अकाउंट में आ जाए।', 'अगर व्यक्ति रिप्लेसमेंट अवधि में छोड़ दे, तो कमीशन नहीं मिलता। अगर क्लाइंट को पैसा वापस जाता है, तो वह हिस्सा आपके अगले भुगतान से काटा जाता है।', 'भुगतान हर महीने की 10 तारीख को, TDS काटकर, आपके अपने नाम के बैंक अकाउंट में होता है। बदला हुआ अकाउंट 15 दिन रुकता है।', 'एक जॉइनिंग पर सारे कमीशन मिलाकर कभी फ़ीस के आधे से ज़्यादा नहीं होते।', 'क्लाइंट पार्टनर: अगर TeamLink बिना कारण आपका समझौता ख़त्म करे, तो अगले 12 महीनों में, या आपके पहले 36 महीनों के बचे समय में (जो कम हो), जॉइन करने वालों पर आपको लेवल 1 का हिस्सा मिलता है। अगर आप ख़त्म करें, या TeamLink किसी कारण से ख़त्म करे, तो उस दिन के बाद कुछ नहीं मिलता। आपके अधिकार बेचे या किसी और को दिए नहीं जा सकते।', 'आपकी मृत्यु होने पर, आपकी कमाई हुई रकम प्रोफ़ाइल में दर्ज नॉमिनी को मिलती है। क्लाइंट पार्टनर के लिए, 6 और महीनों तक लेवल 1 का हिस्सा भी।', 'रेट में बदलाव 60 दिन पहले (रिक्रूटर के लिए 30 दिन पहले) बताया जाता है, और सिर्फ़ नए रेफ़रल और उन कंपनियों पर लागू होता है जिन्होंने अभी साइन नहीं किया है।']],
  ['आचार संहिता', ['आप स्वतंत्र रेफ़रल पार्टनर हैं, TeamLink के कर्मचारी या एजेंट नहीं। TeamLink का नाम, लोगो या ईमेल अपना बताकर इस्तेमाल न करें।', 'फ़ीस न बताएँ, नौकरी का वादा न करें, और किसी से पैसे, नकद या चेक न लें। क्लाइंट सिर्फ़ TeamLink के बैंक अकाउंट में भुगतान करते हैं।', 'क्लाइंट के स्टाफ़, TeamLink के स्टाफ़ या उम्मीदवार को कभी पैसे, तोहफ़ा या हिस्सा न दें और न उनसे लें।', 'TeamLink के ज़रिए मिले क्लाइंट, उम्मीदवार या स्टाफ़ को किसी दूसरी कंपनी में न ले जाएँ। आपके छोड़ने के 12 महीने बाद तक यह लागू रहता है। यहाँ मिली जानकारी गोपनीय रखें।']],
  ['अगर नियम टूटे', ['पोर्टल गलत इस्तेमाल पर नज़र रखता है। कार्रवाई से पहले TeamLink आपको लिखता है, और जवाब के लिए आपके पास 7 दिन होते हैं।', 'पहली बार लिखित चेतावनी। दूसरी बार वह कमीशन नहीं मिलता और अकाउंट 90 दिन रुकता है। तीसरी बार अकाउंट बंद हो जाता है।', 'उम्मीदवार से पैसे लेने, झूठे दस्तावेज़, झूठी सहमति और रिश्वत पर अकाउंट तुरंत बंद होता है। बकाया कमीशन नहीं मिलता, और आपका PAN, बैंक अकाउंट और डिवाइस फिर इस्तेमाल नहीं हो सकते। हम पुलिस के पास जा सकते हैं।', 'आप 30 दिनों के अंदर एक बार अपील कर सकते हैं। जिसने फ़ैसला नहीं लिया था, वह व्यक्ति 15 कामकाजी दिनों में लिखकर जवाब देता है।']],
  ['विवाद', ['आप क्रेडिट या भुगतान के फ़ैसले पर 30 दिनों के अंदर विवाद कर सकते हैं। हम 7 दिनों में, और अपील पर 15 कामकाजी दिनों में लिखकर जवाब देते हैं। उसके बाद मामला आर्बिट्रेशन में जाता है। सिर्फ़ विवाद वाला भुगतान रुकता है।', 'आप कभी भी “समस्या बताएँ” पेज पर समस्या बता सकते हैं। हम नहीं बताते कि किसने बताया।']],
] } };

// Section 12.3. {referrer}, {client} and {job} are filled in on the page; the proof names them by partner and referral code. The second line is shown when TeamLink itself puts someone forward.
const officer = c.grievanceOfficer ?? contact;
const CONSENT = {
  en: { name: 'English', title: 'May we use your details?', by: '{referrer} gave your details to TeamLink for this job: {job}', forward: 'TeamLink would like to send your profile to {client} for this job: {job}', points: [
    `${NAME} will use your name, phone, email and CV only to assess you for jobs, and to share your profile with hiring companies for roles you approve.`, 'By agreeing you confirm that you are 18 or older.', 'TeamLink never charges candidates. If anyone asked you for money, say no here and tell us when we call.', 'You can change your mind at any time with this same link.',
    `You can withdraw consent, or ask for correction or deletion, at any time at ${DATA_LINK}.${officer ? ` Grievance officer: ${officer}.` : ''}`,
  ], yes: 'Yes, I agree', no: 'No, do not use them', undo: 'I changed my mind', agreed: 'You agreed. TeamLink will call you soon.', refused: 'Thank you. TeamLink will not use your details for this job.',
    sent: 'To agree, enter the 6-digit code we sent by SMS to your own phone. Do not give it to anyone, even the person who referred you.', code: '6-digit code', confirm: 'Confirm: I agree', again: 'Send a new code' },
  te: { name: 'తెలుగు', title: 'మీ వివరాలను మేము వాడవచ్చా?', by: '{referrer} ఈ ఉద్యోగం కోసం మీ వివరాలను TeamLink కు ఇచ్చారు: {job}', forward: 'ఈ ఉద్యోగం కోసం మీ ప్రొఫైల్‌ను {client} కు పంపడానికి TeamLink మీ అనుమతి కోరుతోంది: {job}', points: [
    `${NAME} మీ పేరు, ఫోన్, ఈమెయిల్, CV లను ఉద్యోగాలకు మిమ్మల్ని పరిశీలించడానికి, మీరు అంగీకరించిన ఉద్యోగాల కోసం నియమించుకునే సంస్థలకు మీ ప్రొఫైల్ పంపడానికి మాత్రమే వాడుతుంది.`, 'అంగీకరిస్తే, మీకు 18 ఏళ్లు నిండాయని నిర్ధారిస్తున్నారు.', 'TeamLink క్యాండిడేట్ల నుంచి ఎప్పుడూ డబ్బు తీసుకోదు. ఎవరైనా డబ్బు అడిగితే, ఇక్కడ "వద్దు" అని చెప్పి, మేము కాల్ చేసినప్పుడు మాకు చెప్పండి.', 'ఇదే లింక్‌తో ఎప్పుడైనా మీ అంగీకారాన్ని వెనక్కి తీసుకోవచ్చు.',
    `అంగీకారాన్ని వెనక్కి తీసుకోవడానికి, వివరాలు సరిచేయించడానికి లేదా తొలగించమని అడగడానికి ఎప్పుడైనా: ${DATA_LINK}.${officer ? ` ఫిర్యాదుల అధికారి: ${officer}.` : ''}`,
  ], yes: 'అవును, అంగీకరిస్తున్నాను', no: 'వద్దు, వాడకండి', undo: 'నా నిర్ణయం మార్చుకున్నాను', agreed: 'మీరు అంగీకరించారు. TeamLink త్వరలో మీకు కాల్ చేస్తుంది.', refused: 'ధన్యవాదాలు. ఈ ఉద్యోగం కోసం TeamLink మీ వివరాలను వాడదు.',
    sent: 'అంగీకరించడానికి, మీ ఫోన్‌కు SMS లో పంపిన 6 అంకెల కోడ్‌ను ఇక్కడ ఇవ్వండి. ఆ కోడ్‌ను ఎవరికీ చెప్పకండి, మిమ్మల్ని రిఫర్ చేసిన వ్యక్తికి కూడా.', code: '6 అంకెల కోడ్', confirm: 'నిర్ధారించండి: అంగీకరిస్తున్నాను', again: 'కొత్త కోడ్ పంపండి' },
  hi: { name: 'हिन्दी', title: 'क्या हम आपकी जानकारी इस्तेमाल कर सकते हैं?', by: '{referrer} ने इस नौकरी के लिए आपकी जानकारी TeamLink को दी है: {job}', forward: 'TeamLink इस नौकरी के लिए आपकी प्रोफ़ाइल {client} को भेजना चाहता है: {job}', points: [
    `${NAME} आपका नाम, फ़ोन, ईमेल और CV सिर्फ़ नौकरियों के लिए आपको परखने और आपकी मंज़ूर की हुई नौकरियों के लिए कंपनियों को आपकी प्रोफ़ाइल भेजने में इस्तेमाल करेगा।`, 'सहमति देकर आप पुष्टि करते हैं कि आपकी उम्र 18 साल या उससे ज़्यादा है।', 'TeamLink उम्मीदवारों से कभी पैसे नहीं लेता। अगर किसी ने पैसे माँगे हैं, तो यहाँ "नहीं" चुनें और हमारे कॉल पर हमें बताएँ।', 'आप इसी लिंक से कभी भी अपना फ़ैसला बदल सकते हैं।',
    `सहमति वापस लेने, जानकारी सुधारने या हटाने के लिए कभी भी: ${DATA_LINK}.${officer ? ` शिकायत अधिकारी: ${officer}.` : ''}`,
  ], yes: 'हाँ, मैं सहमत हूँ', no: 'नहीं, इस्तेमाल न करें', undo: 'मैंने अपना फ़ैसला बदल लिया', agreed: 'आपने सहमति दे दी है। TeamLink जल्द ही आपको कॉल करेगा।', refused: 'धन्यवाद। TeamLink इस नौकरी के लिए आपकी जानकारी इस्तेमाल नहीं करेगा।',
    sent: 'सहमति देने के लिए, आपके फ़ोन पर SMS से भेजा गया 6 अंकों का कोड यहाँ डालें। यह कोड किसी को न बताएँ, आपको रेफ़र करने वाले को भी नहीं।', code: '6 अंकों का कोड', confirm: 'पुष्टि करें: मैं सहमत हूँ', again: 'नया कोड भेजें' },
};

const plain = (t) => [t.title, ...t.sections.flatMap(([h, lines]) => ['', ...(h ? [h] : []), ...lines.map((l) => `- ${l}`)])].join('\n');
const plainConsent = (t) => [t.title, '', t.by, `/ ${t.forward}`, '', ...t.points.map((l) => `- ${l}`), '', `[${t.yes}]  [${t.no}]`].join('\n');
const each = (langs, fn) => Object.fromEntries(Object.entries(langs).map(([k, t]) => [k, fn(t)]));
const withHash = (langs, toText) => each(langs, (t) => ({ ...t, hash: sha256(toText(t)) }));

export const pages = { ...PAGES, terms: withHash(TERMS, plain) };
export const consentTexts = withHash(CONSENT, plainConsent);

// What a person accepts, by kind: version, and per language the plain text with its hash.
export const accepted = {
  PARTNER_TERMS: { version: policy.partnerTermsVersion, texts: each(pages.terms, (t) => ({ body: plain(t), hash: t.hash })) },
  CANDIDATE_CONSENT: { version: policy.consentNoticeVersion, texts: each(consentTexts, (t) => ({ body: plainConsent(t), hash: t.hash })) },
};

// Section 12.7, and what this module had to decide without an answer in the document.
export const FOR_THE_LAWYER = [
  'The wording of every page, in each language, and which languages the privacy notice must be in.',
  `The periods: requests answered in ${p.requestDays} days, resumes ${p.resumeDays} days, candidates ${p.candidateDays} days, tax records ${p.taxYears} financial years. Only the last one is from the requirements document.`,
  'Whether some details must be kept for one year even when the person asks for erasure (DPDP Rules 2025).', 'Whether the portal is an "intermediary", and so what the grievance officer page must say.', 'The arbitration, 12-month and "commission is lost" clauses in the partner rules.',
];
export const missingDetails = () => Object.entries({ COMPANY_ADDRESS: c.address, COMPANY_CIN: c.cin, COMPANY_PHONE: c.phone, COMPANY_EMAIL: c.email, COMPANY_WEBSITE: c.website, GRIEVANCE_OFFICER: c.grievanceOfficer }).filter(([, v]) => !v).map(([k]) => k);
