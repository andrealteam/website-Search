// Maps everyday words to Overture Maps category names.
// A word that is not listed still works: it is matched against category and business names.
const GROUPS = [
  [['gym', 'fitness', 'fitness center', 'fitness centre', 'health club'], ['gym', 'fitness_studio', 'boxing_gym']],
  [['yoga', 'yoga class'], ['yoga_studio']],
  [['restaurant', 'eatery', 'diner', 'dining', 'places to eat'], ['restaurant']],
  [['cafe', 'coffee', 'coffee shop', 'tea shop'], ['cafe', 'coffee_shop', 'coffee_roastery', 'tea_room']],
  [['fast food', 'takeaway', 'takeout'], ['fast_food_restaurant']],
  [['bar', 'pub'], ['bar', 'pub', 'gastropub']],
  [['bakery', 'cake shop'], ['bakery', 'cake_shop', 'patisserie_cake_shop']],
  [['school'], ['school', 'elementary_school', 'middle_school', 'high_school', 'private_school', 'public_school', 'montessori_school']],
  [['preschool', 'kindergarten', 'playschool', 'play school', 'nursery school'], ['preschool', 'day_care_preschool']],
  [['daycare', 'day care', 'creche', 'child care', 'childcare'], ['child_care_and_day_care', 'day_care_preschool']],
  [['college', 'university'], ['college_university']],
  [['coaching', 'coaching center', 'coaching centre', 'tuition', 'tutor', 'tutoring'], ['tutoring_service', 'private_tutor']],
  [['shop', 'store', 'retail', 'retailer', 'shopping'], ['shopping']],
  [['mall', 'shopping mall', 'shopping center', 'shopping centre'], ['shopping_mall']],
  [['grocery', 'grocery store', 'grocer', 'supermarket', 'kirana'], ['grocery_store', 'supermarket', 'greengrocer', 'convenience_store']],
  [['clothes', 'clothing', 'clothes shop', 'boutique', 'fashion', 'garment'], ['clothing_store', 'fashion_and_apparel_store', 'boutique']],
  [['jeweller', 'jeweler', 'jewellery', 'jewelry', 'jewellery shop', 'jewelry shop'], ['jewelry_store']],
  [['book shop', 'bookshop', 'bookstore', 'book store'], ['bookstore', 'used_bookstore', 'academic_bookstore']],
  [['mobile shop', 'mobile store', 'phone shop', 'mobile phone shop'], ['mobile_phone_store', 'mobile_phone_repair']],
  [['electronics', 'electronics shop'], ['electronics_store', 'computer_store', 'mobile_phone_store']],
  [['furniture', 'furniture shop'], ['furniture_store']],
  [['hardware', 'hardware shop'], ['hardware_store']],
  [['pharmacy', 'chemist', 'drugstore', 'medical store', 'medical shop'], ['pharmacy', 'drugstore', 'pharmacy_and_drug_store']],
  [['hospital'], ['hospital', 'general_hospital', 'specialty_hospital', 'childrens_hospital']],
  [['doctor', 'physician', 'gp'], ['doctors_office', 'doctor', 'family_practice', 'outpatient_care_facility', 'medical_service']],
  [['clinic', 'medical clinic'], ['outpatient_care_facility', 'walk_in_clinic', 'urgent_care_clinic', 'public_health_clinic', 'doctors_office']],
  [['dentist', 'dental', 'dental clinic', 'orthodontist'], ['dental_clinic', 'general_dentistry', 'cosmetic_dentistry', 'pediatric_dentistry', 'orthodontics']],
  [['optician', 'eye doctor', 'eye clinic', 'optical shop', 'eyewear'], ['vision_or_eye_care_clinic', 'eyewear_store', 'optometrist', 'ophthalmologist']],
  [['vet', 'veterinarian', 'veterinary', 'animal hospital'], ['veterinarian', 'veterinary_care', 'animal_hospital', 'emergency_pet_hospital']],
  [['pet shop', 'pet store'], ['pet_store', 'animal_and_pet_store']],
  [['salon', 'beauty parlour', 'beauty parlor', 'parlour', 'parlor', 'beauty salon'], ['beauty_salon', 'hair_salon', 'nail_salon', 'kids_hair_salon']],
  [['hairdresser', 'hair salon', 'haircut'], ['hair_salon', 'barber', 'kids_hair_salon']],
  [['barber', 'barber shop'], ['barber']],
  [['spa', 'massage'], ['spa', 'day_spa', 'health_spa', 'medical_spa', 'massage_therapy', 'massage']],
  [['hotel'], ['hotel', 'resort', 'inn']],
  [['hostel', 'pg', 'guest house', 'guesthouse'], ['hostel', 'bed_and_breakfast', 'private_lodging', 'guest_house']],
  [['lawyer', 'attorney', 'advocate', 'law firm', 'legal'], ['attorney_or_law_firm', 'legal_service']],
  [['accountant', 'ca', 'chartered accountant', 'tax consultant'], ['accountant', 'tax_service', 'bookkeeper']],
  [['real estate', 'estate agent', 'property dealer', 'realtor', 'real estate agent'], ['real_estate_service', 'real_estate_agent']],
  [['insurance', 'insurance agent'], ['insurance_agency', 'auto_insurance', 'life_insurance', 'health_insurance_office']],
  [['bank'], ['bank', 'bank_or_credit_union']],
  [['plumber', 'plumbing'], ['plumbing']],
  [['electrician'], ['electrician']],
  [['mechanic', 'garage', 'car repair', 'auto repair', 'car service'], ['automotive_repair', 'auto_body_shop', 'automotive_service']],
  [['car dealer', 'car showroom', 'auto dealer'], ['auto_dealer', 'used_auto_dealer']],
  [['petrol pump', 'petrol station', 'gas station', 'fuel station'], ['gas_station', 'fueling_station', 'truck_gas_station']],
  [['laundry', 'dry cleaner', 'dry cleaning', 'laundromat'], ['laundry_service', 'dry_cleaning', 'laundromat']],
  [['cleaner', 'cleaning', 'cleaning service'], ['cleaning_service', 'home_cleaning', 'office_cleaning', 'carpet_cleaning']],
  [['mover', 'packers and movers', 'moving company'], ['mover']],
  [['courier', 'delivery service'], ['courier_and_delivery_service', 'shipping_or_delivery_service']],
  [['photographer', 'photography', 'photo studio'], ['photography_service', 'event_photography_service', 'session_photography_service']],
  [['wedding planner', 'event planner', 'event management'], ['party_and_event_planning', 'wedding_planning']],
  [['caterer', 'catering'], ['caterer']],
  [['florist', 'flower shop'], ['florist', 'flowers_and_gifts_store']],
  [['travel agent', 'travel agency', 'tour operator'], ['travel_agent', 'travel_service', 'travel_company']],
  [['marketing agency', 'advertising agency', 'digital marketing', 'ad agency'], ['marketing_agency', 'advertising_agency', 'internet_marketing_service']],
  [['it company', 'software company', 'software', 'it service'], ['software_development', 'it_service_and_computer_repair', 'it_consultant']],
  [['coworking', 'coworking space', 'co working space', 'shared office'], ['coworking_space', 'shared_office_space']],
  [['architect'], ['architect', 'architectural_designer']],
  [['cinema', 'movie theater', 'movie theatre'], ['movie_theater']],
  [['church'], ['christian_place_of_worship']],
  [['temple', 'mandir'], ['hindu_place_of_worship', 'buddhist_place_of_worship']],
  [['mosque', 'masjid'], ['muslim_place_of_worship']],
];

export const CATEGORY_WORDS = new Map();
for (const [words, categories] of GROUPS) {
  for (const word of words) CATEGORY_WORDS.set(word, categories);
}

// Very small English singulariser; enough for "gyms", "bakeries", "churches".
export function singular(word) {
  if (word.length <= 3 || /(ss|us|is)$/.test(word)) return word;
  if (/ies$/.test(word)) return word.slice(0, -3) + 'y';
  if (/(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

export function singularPhrase(phrase) {
  return phrase.split(' ').map(singular).join(' ');
}

export function lookupCategory(phrase) {
  return CATEGORY_WORDS.get(phrase) || CATEGORY_WORDS.get(singularPhrase(phrase)) || null;
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

// Used only when a search found nothing: "restarant" -> "restaurant".
export function suggestWord(phrase) {
  const target = singularPhrase(phrase.toLowerCase().trim());
  if (target.length < 4) return null;
  const limit = target.length < 7 ? 1 : 2;
  let best = null;
  let bestDistance = limit + 1;
  for (const word of CATEGORY_WORDS.keys()) {
    if (Math.abs(word.length - target.length) > limit) continue;
    const distance = editDistance(target, word);
    if (distance > 0 && distance < bestDistance) [best, bestDistance] = [word, distance];
  }
  return best;
}

export function categoryLabel(slug) {
  if (!slug) return '';
  const text = slug.replace(/_/g, ' ').replace(/\b(b2b|atm|it|rv|vr|dj)\b/g, (s) => s.toUpperCase());
  return text[0].toUpperCase() + text.slice(1);
}
