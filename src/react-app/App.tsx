import { Fragment, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  AVAILABILITY_STREAM,
  BOOKING_DAYS,
  DEFAULT_MODE,
  TEST_SCAN,
  includesStartTime,
  type GridResponse,
  type Mode,
  type ScanMode,
  type ScanStatus,
  type SlotDetail,
  type SlotDetailsResponse,
} from "../availability";
import { startAutoRefresh } from "./autoRefresh";
import { readAvailability } from "./readAvailability";
import { londonTime } from "../london";
import { AvailabilityTable } from "./AvailabilityTable";
import { bookingDays, validateGrid } from "./grid";
import { Filters, type Filter } from "./Filters";
import type { Option } from "./filterSummary";
import "./App.css";

const scanStyles = {
  success: { color: "#99FF99", label: "Scan successful" },
  failed: { color: "#FF3333", label: "Scan failed or incomplete" },
};

type ActiveSlotDialog = { date: string; time: string; title: string } | null;
type ScanSettings = { venueIds: string[]; mode: ScanMode };

function scanParams(mode: ScanMode) {
  return mode === "test" ? "test=yes" : `test=no&mode=${mode}`;
}

type IndoorsOption = "Yes" | "No";
type FloodlightsOption = "Yes" | "No";
type TravelDistanceBucket = "< 30m" | "30m - 45m" | "45m - 1h" | "1h+";
type TravelDifficultyOption = "Easy" | "Hard";
type TravelPriceBucket = "< 2" | "2 - 3" | "3 - 4" | "4+";
type FreeOption = "Yes" | "No";
type CourtQualityOption = "Great" | "Good" | "Bad" | "Unconfirmed";
type TowerHamletsOption = "Yes" | "No";


type Court = {
  id: string;
  label: string;
  indoors: boolean;
  floodlights: boolean;
  travelDistance: number;
  travelDifficulty: TravelDifficultyOption;
  travelPrice: number;
  free: boolean;
  courtQuality: CourtQualityOption;
  towerHamlets: boolean;
};

function formatUpdatedLondon(ts: string) {
  const instant = Date.parse(ts);
  const { date, time } = londonTime(instant);
  return `${date} ${time}:${String(new Date(instant).getUTCSeconds()).padStart(2, "0")}`;
}

function formatSlotDialogTitle(dateISO: string, time: string) {
  const d = new Date(`${dateISO}T00:00:00`);
  if (Number.isNaN(d.getTime())) return `${dateISO} @ ${time}`;
  const day = String(d.getDate()).padStart(2, "0");
  const month = d.toLocaleDateString("en-GB", { month: "short" });
  return `${day} ${month} @ ${time}`;
}

function matchesTravelDistance(bucket: TravelDistanceBucket, mins: number) {
  if (bucket === "< 30m") return mins < 30;
  if (bucket === "30m - 45m") return mins >= 30 && mins < 45;
  if (bucket === "45m - 1h") return mins >= 45 && mins < 60;
  return mins >= 60;
}

function matchesTravelPrice(bucket: TravelPriceBucket, price: number) {
  if (bucket === "< 2") return price < 2;
  if (bucket === "2 - 3") return price >= 2 && price < 3;
  if (bucket === "3 - 4") return price >= 3 && price < 4;
  return price >= 4;
}

const COURTS: Court[] = [
  { id: "bethnal_green_gardens", label: "Bethnal Green Gardens", indoors: false, floodlights: true, travelDistance: 35, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Great", towerHamlets: true },
  { id: "king_edward_memorial_park", label: "King Edward Memorial Park", indoors: false, floodlights: false, travelDistance: 25, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Great", towerHamlets: true },
  { id: "poplar_recreation_ground", label: "Poplar Recreation Ground", indoors: false, floodlights: false, travelDistance: 17, travelDifficulty: "Easy", travelPrice: 1.75, free: false, courtQuality: "Good", towerHamlets: true },
  { id: "ropemakers_fields", label: "Ropemakers Fields", indoors: false, floodlights: false, travelDistance: 19, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Good", towerHamlets: true },
  { id: "st_johns_park", label: "St Johns Park", indoors: false, floodlights: true, travelDistance: 10, travelDifficulty: "Easy", travelPrice: 0.0, free: false, courtQuality: "Good", towerHamlets: true },
  { id: "victoria_park", label: "Victoria Park", indoors: false, floodlights: false, travelDistance: 48, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Great", towerHamlets: true },
  { id: "wapping_gardens", label: "Wapping Gardens", indoors: false, floodlights: false, travelDistance: 31, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Good", towerHamlets: true },
  { id: "alperton_sports_ground", label: "Alperton Sports Ground", indoors: false, floodlights: false, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 5.65, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "altash_gardens", label: "Altash Gardens", indoors: false, floodlights: false, travelDistance: 50, travelDifficulty: "Hard", travelPrice: 5.75, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "archbishops_park", label: "Archbishops Park", indoors: false, floodlights: false, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 3.1, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "avondale_park", label: "Avondale Park", indoors: false, floodlights: true, travelDistance: 55, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "barkingside_recreation_ground", label: "Barkingside Recreation Ground", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "barley_lane_rec_ground", label: "Barley Lane Rec Ground", indoors: false, floodlights: false, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "battersea_park", label: "Battersea Park", indoors: false, floodlights: true, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.85, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "belair_park", label: "Belair Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "blackheath_park", label: "Blackheath Park", indoors: false, floodlights: false, travelDistance: 35, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "bostall_gardens", label: "Bostall Gardens", indoors: false, floodlights: false, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 3.2, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "britannia_leisure_centre", label: "Britannia Leisure Centre", indoors: false, floodlights: true, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "bruce_castle", label: "Bruce Castle", indoors: false, floodlights: true, travelDistance: 75, travelDifficulty: "Easy", travelPrice: 7.0, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "brunswick_park", label: "Brunswick Park", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "burgess_park", label: "Burgess Park", indoors: false, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 4.65, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "canning_town_recreation_ground", label: "Canning Town Recreation Ground", indoors: false, floodlights: false, travelDistance: 30, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "central_park", label: "Central Park", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "chapmans_green", label: "Chapmans Green", indoors: false, floodlights: false, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 3.9, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "chelmsford_square", label: "Chelmsford Square", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "chestnuts_park", label: "Chestnuts Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 3.9, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "clapham_common", label: "Clapham Common", indoors: false, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "clayhall_park", label: "Clayhall Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "clissold_park", label: "Clissold Park", indoors: false, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "downhills_park", label: "Downhills Park", indoors: false, floodlights: false, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 3.9, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "down_lane_park", label: "Down Lane Park", indoors: false, floodlights: true, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "dulwich_park", label: "Dulwich Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "eel_brook_common", label: "Eel Brook Common", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "elmhurst_gardens", label: "Elmhurst Gardens", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "eton_grove", label: "Eton Grove", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "finsbury_park", label: "Finsbury Park", indoors: false, floodlights: true, travelDistance: 55, travelDifficulty: "Hard", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "geraldine_mary_harmsworth", label: "Geraldine Mary Harmsworth", indoors: false, floodlights: true, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 3.1, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "gladstone_park", label: "Gladstone Park", indoors: false, floodlights: true, travelDistance: 55, travelDifficulty: "Easy", travelPrice: 3.9, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "goodmayes_park", label: "Goodmayes Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "gooseley_playing_fields", label: "Gooseley Playing Fields", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Hard", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "hackney_downs_park", label: "Hackney Downs Park", indoors: false, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "harold_wood_park", label: "Harold Wood Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "harrow_lodge_park", label: "Harrow Lodge Park", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Easy", travelPrice: 3.8, free: true, courtQuality: "Bad", towerHamlets: false },
  { id: "hermit_road", label: "Hermit Road", indoors: false, floodlights: false, travelDistance: 35, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "hillside_gardens_park", label: "Hillside Gardens Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "holland_park", label: "Holland Park", indoors: false, floodlights: true, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "honor_oak_recreation_ground", label: "Honor Oak Recreation Ground", indoors: false, floodlights: false, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "hurlingham_park", label: "Hurlingham Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "islington_tennis_centre_indoors", label: "Islington Tennis Centre (Indoors)", indoors: true, floodlights: true, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "islington_tennis_centre_outdoors", label: "Islington Tennis Centre (Outdoors)", indoors: false, floodlights: true, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "joe_white_gardens", label: "Joe White Gardens", indoors: false, floodlights: false, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 3.1, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "john_orwell_sports_centre", label: "John Orwell Sports Centre", indoors: false, floodlights: true, travelDistance: 30, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Bad", towerHamlets: false },
  { id: "kennington_park", label: "Kennington Park", indoors: false, floodlights: true, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 3.1, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "kensington_memorial_park", label: "Kensington Memorial Park", indoors: false, floodlights: true, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.85, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "kidbrooke_green", label: "Kidbrooke Green", indoors: false, floodlights: false, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "king_edward_vii_park", label: "King Edward VII Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "ladywell_fields", label: "Ladywell Fields", indoors: false, floodlights: true, travelDistance: 35, travelDifficulty: "Easy", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "larkhall_park", label: "Larkhall Park", indoors: false, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "lee_valley_hockey_and_tennis_centre_indoors", label: "Lee Valley Hockey and Tennis Centre (Indoors)", indoors: true, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 4.05, free: false, courtQuality: "Great", towerHamlets: false },
  { id: "lee_valley_hockey_and_tennis_centre_outdoors", label: "Lee Valley Hockey and Tennis Centre (Outdoors)", indoors: false, floodlights: true, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 4.05, free: false, courtQuality: "Great", towerHamlets: false },
  { id: "linford_christie_sports_centre", label: "Linford Christie Sports Centre", indoors: false, floodlights: true, travelDistance: 70, travelDifficulty: "Easy", travelPrice: 3.6, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "little_ilford_park", label: "Little Ilford Park", indoors: false, floodlights: true, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.2, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "lodge_farm_park", label: "Lodge Farm Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "london_fields_park", label: "London Fields Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Hard", travelPrice: 1.75, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "loxford_park", label: "Loxford Park", indoors: false, floodlights: false, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "lyle_park", label: "Lyle Park", indoors: false, floodlights: true, travelDistance: 30, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "manor_house_gardens", label: "Manor House Gardens", indoors: false, floodlights: false, travelDistance: 35, travelDifficulty: "Easy", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "maryon_park", label: "Maryon Park", indoors: false, floodlights: false, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "mayow_park", label: "Mayow Park", indoors: false, floodlights: false, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "millfields_park", label: "Millfields Park", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Hard", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "myatts_fields_park", label: "Myatts Fields Park", indoors: false, floodlights: false, travelDistance: 50, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "new_river_leisure_centre_indoors", label: "New River Leisure Centre (Indoors)", indoors: true, floodlights: true, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 3.9, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "new_river_leisure_centre_outdoors", label: "New River Leisure Centre (Outdoors)", indoors: false, floodlights: true, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 3.9, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "oliver_tambo_recreation_ground", label: "Oliver Tambo Recreation Ground", indoors: false, floodlights: true, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 7.7, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "parliament_hill_fields", label: "Parliament Hill Fields", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "plashet_park", label: "Plashet Park", indoors: false, floodlights: false, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "plumstead_common", label: "Plumstead Common", indoors: false, floodlights: false, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 4.95, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "preston_park", label: "Preston Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "priory_park", label: "Priory Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 7.7, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "raphael_park", label: "Raphael Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Easy", travelPrice: 3.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "ray_park", label: "Ray Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "roe_green_park", label: "Roe Green Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Easy", travelPrice: 4.8, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "royal_victoria_gardens", label: "Royal Victoria Gardens", indoors: false, floodlights: false, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 2.5, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "ruskin_park", label: "Ruskin Park", indoors: false, floodlights: false, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 3, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "seven_kings_park", label: "Seven Kings Park", indoors: false, floodlights: false, travelDistance: 65, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "south_park", label: "South Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "southwark_park", label: "Southwark Park", indoors: false, floodlights: false, travelDistance: 25, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "spring_hill_recreation_ground", label: "Spring Hill Recreation Ground", indoors: false, floodlights: false, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "stationers_park", label: "Stationers Park", indoors: false, floodlights: false, travelDistance: 60, travelDifficulty: "Hard", travelPrice: 7.7, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "stratford_park", label: "Stratford Park", indoors: false, floodlights: true, travelDistance: 40, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Good", towerHamlets: false },
  { id: "streatham_vale_park", label: "Streatham Vale Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 6.6, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "sydenham_wells_park", label: "Sydenham Wells Park", indoors: false, floodlights: false, travelDistance: 70, travelDifficulty: "Hard", travelPrice: 4.05, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "tanner_st_park", label: "Tanner St Park", indoors: false, floodlights: false, travelDistance: 35, travelDifficulty: "Easy", travelPrice: 3.1, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "vale_farm", label: "Vale Farm", indoors: false, floodlights: false, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 6.55, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "valentines_park", label: "Valentines Park", indoors: false, floodlights: false, travelDistance: 55, travelDifficulty: "Easy", travelPrice: 3.2, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "vauxhall_park", label: "Vauxhall Park", indoors: false, floodlights: false, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 3.6, free: false, courtQuality: "Unconfirmed", towerHamlets: false },
  { id: "west_ham_park", label: "West Ham Park", indoors: false, floodlights: false, travelDistance: 45, travelDifficulty: "Easy", travelPrice: 2.3, free: false, courtQuality: "Bad", towerHamlets: false },
  { id: "woodcock_park", label: "Woodcock Park", indoors: false, floodlights: false, travelDistance: 80, travelDifficulty: "Hard", travelPrice: 6.55, free: true, courtQuality: "Unconfirmed", towerHamlets: false },
];

const indoorsOptions: Option[] = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

const floodlightsOptions: Option[] = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

const travelDistanceOptions: Option[] = [
  { value: "< 30m", label: "< 30m" },
  { value: "30m - 45m", label: "30m - 45m" },
  { value: "45m - 1h", label: "45m - 1h" },
  { value: "1h+", label: "1h+" },
];

const travelDifficultyOptions: Option[] = [
  { value: "Easy", label: "Easy" },
  { value: "Hard", label: "Hard" },
];

const travelPriceOptions: Option[] = [
  { value: "< 2", label: "< 2" },
  { value: "2 - 3", label: "2 - 3" },
  { value: "3 - 4", label: "3 - 4" },
  { value: "4+", label: "4+" },
];

const freeOptions: Option[] = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

const courtQualityOptions: Option[] = [
  { value: "Great", label: "Great" },
  { value: "Good", label: "Good" },
  { value: "Bad", label: "Bad" },
  { value: "Unconfirmed", label: "Unconfirmed" },
];

const towerHamletsOptions: Option[] = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

const defaultSelectedIndoors = indoorsOptions.map((o) => o.value);
const defaultSelectedFloodlights = floodlightsOptions.map((o) => o.value);
const defaultSelectedTravelDistances = travelDistanceOptions.map((o) => o.value);
const defaultSelectedTravelDifficulties = travelDifficultyOptions.map((o) => o.value);
const defaultSelectedTravelPrices = travelPriceOptions.map((o) => o.value);
const defaultSelectedFree = freeOptions.map((o) => o.value);
const defaultSelectedCourtQualities = courtQualityOptions.map((o) => o.value);
const defaultSelectedTowerHamlets = ["Yes"];

const SCRAPEABLE_VENUE_IDS = COURTS.map((court) => court.id);
const TEST_COURTS = COURTS.filter((court) => court.id === TEST_SCAN.venueId);
const TEST_IDS = [TEST_SCAN.venueId];

export default function App() {
  const [data, setData] = useState<GridResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedSlot, setSelectedSlot] = useState<ActiveSlotDialog>(null);
  const [slotDetails, setSlotDetails] = useState<SlotDetail[]>([]);
  const [slotDetailsLoading, setSlotDetailsLoading] = useState(false);
  const slotDetailsCache = useRef<Map<string, SlotDetail[]>>(new Map());

  const [selectedIndoors, setSelectedIndoors] = useState<string[]>(defaultSelectedIndoors);
  const [selectedFloodlights, setSelectedFloodlights] = useState<string[]>(defaultSelectedFloodlights);
  const [selectedTravelDistances, setSelectedTravelDistances] = useState<string[]>(defaultSelectedTravelDistances);
  const [selectedTravelDifficulties, setSelectedTravelDifficulties] = useState<string[]>(defaultSelectedTravelDifficulties);
  const [selectedTravelPrices, setSelectedTravelPrices] = useState<string[]>(defaultSelectedTravelPrices);
  const [selectedFree, setSelectedFree] = useState<string[]>(defaultSelectedFree);
  const [selectedCourtQualities, setSelectedCourtQualities] = useState<string[]>(defaultSelectedCourtQualities);
  const [selectedTowerHamlets, setSelectedTowerHamlets] = useState<string[]>(defaultSelectedTowerHamlets);

  // All follows the filters. Keep manual choices when filters temporarily hide them.
  const [manualVenueIds, setManualVenueIds] = useState<string[] | null>(null);
  const [mode, setMode] = useState<Mode>(DEFAULT_MODE);
  const [test, setTest] = useState(true);
  const scanMode = test ? "test" : mode;
  const [now, setNow] = useState(Date.now);
  const days = useMemo(() => bookingDays(now, scanMode), [now, scanMode]);
  const activeSlotDialog = selectedSlot && days.some(day =>
    day.date === selectedSlot.date && includesStartTime(day.window, selectedSlot.time)) ? selectedSlot : null;

  // Expire slots on the hour even between scans, and catch up when a sleeping tab resumes.
  useEffect(() => {
    let timer: number;
    function syncClock() {
      const current = Date.now();
      setNow(current);
      window.clearTimeout(timer);
      timer = window.setTimeout(syncClock, 3_600_000 - current % 3_600_000);
    }
    syncClock();
    document.addEventListener("visibilitychange", syncClock);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", syncClock);
    };
  }, []);

  const courtsMatchingNonVenueFilters = useMemo(() => {
    return COURTS.filter((court) => {
      const indoorsValue: IndoorsOption = court.indoors ? "Yes" : "No";
      const indoorsMatches = selectedIndoors.length === 0 || selectedIndoors.includes(indoorsValue);

      const floodlightsValue: FloodlightsOption = court.floodlights ? "Yes" : "No";
      const floodlightsMatches = selectedFloodlights.length === 0 || selectedFloodlights.includes(floodlightsValue);

      const travelDistanceMatches =
        selectedTravelDistances.length === 0 ||
        selectedTravelDistances.length === travelDistanceOptions.length ||
        selectedTravelDistances.some((bucket) => matchesTravelDistance(bucket as TravelDistanceBucket, court.travelDistance));

      const travelDifficultyMatches = selectedTravelDifficulties.length === 0 || selectedTravelDifficulties.includes(court.travelDifficulty);

      const travelPriceMatches =
        selectedTravelPrices.length === 0 ||
        selectedTravelPrices.length === travelPriceOptions.length ||
        selectedTravelPrices.some((bucket) => matchesTravelPrice(bucket as TravelPriceBucket, court.travelPrice));

      const freeValue: FreeOption = court.free ? "Yes" : "No";
      const freeMatches = selectedFree.length === 0 || selectedFree.includes(freeValue);

      const courtQualityMatches = selectedCourtQualities.length === 0 || selectedCourtQualities.includes(court.courtQuality);

      const towerHamletsValue: TowerHamletsOption = court.towerHamlets ? "Yes" : "No";
      const towerHamletsMatches = selectedTowerHamlets.length === 0 || selectedTowerHamlets.includes(towerHamletsValue);

      return indoorsMatches && floodlightsMatches && travelDistanceMatches && travelDifficultyMatches && travelPriceMatches && freeMatches && courtQualityMatches && towerHamletsMatches;
    }).sort((a, b) => a.label.localeCompare(b.label));
  }, [selectedIndoors, selectedFloodlights, selectedTravelDistances, selectedTravelDifficulties, selectedTravelPrices, selectedFree, selectedCourtQualities, selectedTowerHamlets]);

  const venueOptions = useMemo<Option[]>(() => {
    return courtsMatchingNonVenueFilters.map((court) => ({
      value: court.id,
      label: court.label,
    }));
  }, [courtsMatchingNonVenueFilters]);

  const filteredCourts = useMemo(() => {
    if (manualVenueIds === null) return courtsMatchingNonVenueFilters;
    const selected = courtsMatchingNonVenueFilters.filter((court) => manualVenueIds.includes(court.id));
    return selected.length > 0 ? selected : courtsMatchingNonVenueFilters;
  }, [courtsMatchingNonVenueFilters, manualVenueIds]);

  // Keep the user's regular selection editable while Test overrides the scan.
  const selectedVenueIds = useMemo(() => filteredCourts.map((court) => court.id), [filteredCourts]);
  const matchingCourts = test ? TEST_COURTS : filteredCourts;
  const matchingVenueIds = test ? TEST_IDS : selectedVenueIds;
  const settings: ScanSettings = { venueIds: matchingVenueIds, mode: scanMode };
  const readSettings = useEffectEvent(() => settings);
  const [appliedVenueIds, setAppliedVenueIds] = useState<string[]>(matchingVenueIds);
  const [scanStatuses, setScanStatuses] = useState<Record<string, ScanStatus>>({});

  const [refreshMs, setRefreshMs] = useState(1_800_000);
  const refreshSelectRef = useRef<HTMLSelectElement>(null);
  const hasFetchedInitiallyRef = useRef(false);
  const gridRequestRef = useRef<AbortController | null>(null);

  function changeTest(enabled: boolean) {
    gridRequestRef.current?.abort();
    setTest(enabled);
    setLoading(false);
    setAppliedVenueIds([]);
    setData(null);
    setError(null);
    setScanStatuses({});
    setSelectedSlot(null);
    slotDetailsCache.current.clear();
  }

  const fetchGrid = useCallback(async ({ venueIds, mode }: ScanSettings) => {
    gridRequestRef.current?.abort();
    const nextScrapeableSelected = SCRAPEABLE_VENUE_IDS.filter((id) => venueIds.includes(id));
    setError(null);
    setScanStatuses({});
    setLoading(nextScrapeableSelected.length > 0);
    setAppliedVenueIds(nextScrapeableSelected);
    setData(null);
    slotDetailsCache.current.clear();
    if (nextScrapeableSelected.length === 0) {
      return;
    }

    const request = new AbortController();
    gridRequestRef.current = request;
    try {
      const res = await fetch(
        `/api/availability?venues=${nextScrapeableSelected.join(",")}&days=${mode === "test" ? 1 : BOOKING_DAYS}&${scanParams(mode)}`,
        { cache: "no-store", signal: request.signal, headers: { Accept: AVAILABILITY_STREAM } }
      );
      const response = await readAvailability(res, ({ venue_id, status }) => {
        if (request.signal.aborted) return;
        setScanStatuses((previous) => ({ ...previous, [venue_id]: status }));
      });
      if (request.signal.aborted) return;
      const grid = validateGrid(response, nextScrapeableSelected);
      setScanStatuses(grid.venue_scan_status);
      setData(grid);
    } catch (e) {
      if (request.signal.aborted) return;
      // Keep completed scans if the connection failed partway through the request.
      const failed = Object.fromEntries(nextScrapeableSelected.map((id) => [id, "failed" as const]));
      setScanStatuses((completed) => ({ ...failed, ...completed }));
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hasFetchedInitiallyRef.current) {
      hasFetchedInitiallyRef.current = true;
      void fetchGrid(readSettings());
    }
  }, [fetchGrid]);

  // Listen on the persistent toolbar. A change from System Settings also
  // updates that select before the scheduler reads the new interval.
  useEffect(() => {
    const select = refreshSelectRef.current;
    if (select) return startAutoRefresh(select, readSettings, fetchGrid);
  }, [fetchGrid, refreshMs]);

  const updated = useMemo(() => {
    if (!data?.generated_at) return "—";
    return formatUpdatedLondon(data.generated_at);
  }, [data?.generated_at]);

  const sameVenues = matchingVenueIds.length === appliedVenueIds.length &&
    matchingVenueIds.every(id => appliedVenueIds.includes(id));

  const courtById = useMemo(() => {
    return new Map(COURTS.map((court) => [court.id, court]));
  }, []);

  // Pre-populate slot details cache from the grid response so clicking any
  // available slot is instant — no extra API call needed.
  useEffect(() => {
    if (!data?.venue_slots) return;
    slotDetailsCache.current.clear();
    const grouped = new Map<string, SlotDetail[]>();
    for (const vs of data.venue_slots) {
      const key = `${appliedVenueIds.join(",")}|${vs.date}|${vs.time}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(vs);
    }
    for (const [key, details] of grouped.entries()) {
      slotDetailsCache.current.set(
        key,
        details.sort((a, b) => {
          const left = courtById.get(a.venue_id)?.travelDistance ?? Infinity;
          const right = courtById.get(b.venue_id)?.travelDistance ?? Infinity;
          return left - right;
        })
      );
    }
  }, [data, appliedVenueIds, courtById]);

  const openSlotDialog = useCallback(
    async (date: string, time: string, count: number) => {
      if (count <= 0 || appliedVenueIds.length === 0) {
        return;
      }

      setSelectedSlot({ date, time, title: formatSlotDialogTitle(date, time) });

      const cacheKey = `${appliedVenueIds.join(",")}|${date}|${time}`;
      const cached = slotDetailsCache.current.get(cacheKey);
      if (cached) {
        setSlotDetails(cached);
        setSlotDetailsLoading(false);
        return;
      }

      setSlotDetails([]);
      setSlotDetailsLoading(true);

      const signal = gridRequestRef.current?.signal;
      try {
        const res = await fetch(
          `/api/slot-details?venues=${appliedVenueIds.join(",")}&date=${date}&time=${time}&${scanParams(scanMode)}`,
          { cache: "no-store", signal }
        );

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const payload = (await res.json()) as SlotDetailsResponse;
        if (signal?.aborted) return;
        const sortedVenues = [...payload.venues].sort((a, b) => {
          const left = courtById.get(a.venue_id)?.travelDistance ?? Infinity;
          const right = courtById.get(b.venue_id)?.travelDistance ?? Infinity;
          return left - right;
        });

        if (!sortedVenues.length) {
          setSelectedSlot(null);
          return;
        }
        slotDetailsCache.current.set(cacheKey, sortedVenues);
        setSlotDetails(sortedVenues);
      } catch {
        if (!signal?.aborted) setSelectedSlot(null);
      } finally {
        setSlotDetailsLoading(false);
      }
    },
    [appliedVenueIds, courtById, scanMode]
  );

  useEffect(() => {
    if (!activeSlotDialog) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedSlot(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSlotDialog]);

  const courtFilters: Filter[] = [
    {
      title: "Venues", options: venueOptions, selectedValues: selectedVenueIds, setSelectedValues: setManualVenueIds,
      onSelectAll: () => setManualVenueIds(null), searchable: true, showOnlyButton: true, listMultipleSelections: true,
    },
    { title: "Indoors", options: indoorsOptions, selectedValues: selectedIndoors, setSelectedValues: setSelectedIndoors },
    { title: "Floodlights", options: floodlightsOptions, selectedValues: selectedFloodlights, setSelectedValues: setSelectedFloodlights },
    { title: "Court Quality", options: courtQualityOptions, selectedValues: selectedCourtQualities, setSelectedValues: setSelectedCourtQualities },
    { title: "Free Courts", options: freeOptions, selectedValues: selectedFree, setSelectedValues: setSelectedFree },
    { title: "Tower Hamlets", options: towerHamletsOptions, selectedValues: selectedTowerHamlets, setSelectedValues: setSelectedTowerHamlets },
  ];
  const travelFilters: Filter[] = [
    { title: "Travel Distance", options: travelDistanceOptions, selectedValues: selectedTravelDistances, setSelectedValues: setSelectedTravelDistances },
    { title: "Travel Difficulty", options: travelDifficultyOptions, selectedValues: selectedTravelDifficulties, setSelectedValues: setSelectedTravelDifficulties },
    { title: "Travel Price (£)", options: travelPriceOptions, selectedValues: selectedTravelPrices, setSelectedValues: setSelectedTravelPrices },
  ];

  return (
    <div className="court-app">
      <Filters
        courtFilters={courtFilters}
        travelFilters={travelFilters}
        mode={mode}
        setMode={setMode}
        test={test}
        changeTest={changeTest}
        refreshMs={refreshMs}
        setRefreshMs={setRefreshMs}
        refreshSelectRef={refreshSelectRef}
        updated={updated}
        onRefresh={() => void fetchGrid(settings)}
      />

      <AvailabilityTable
        days={days}
        venueIds={matchingVenueIds}
        data={sameVenues ? data : null}
        error={sameVenues ? error : null}
        loading={sameVenues && loading}
        openSlot={openSlotDialog}
      />

      {activeSlotDialog && (
        <div
          onClick={() => setSelectedSlot(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(5, 10, 20, 0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 100,
          }}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(520px, 100%)",
              maxHeight: "80vh",
              overflowY: "auto",
              borderRadius: 16,
              border: "1px solid rgba(255,255,255,0.12)",
              background: "rgba(20, 31, 52, 0.98)",
              color: "#f1f5ff",
              boxShadow: "0 24px 80px rgba(0,0,0,0.45)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "18px 18px 12px",
                borderBottom: "1px solid rgba(255,255,255,0.08)",
                fontSize: 16,
                fontWeight: 600,
              }}
            >
              <div style={{ fontSize: 17, fontWeight: 600 }}>{activeSlotDialog.title}</div>
              <button
                onClick={() => setSelectedSlot(null)}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  border: "1px solid rgba(255,255,255,0.18)",
                  background: "rgba(28, 40, 65, 1)",
                  color: "inherit",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 0,
                  fontSize: 16,
                  marginTop: -5,
                }}
              >
                X
              </button>
            </div>

            <div style={{ padding: 18, display: "grid", gap: 12, fontSize: 16, fontWeight: 600 }}>
              {slotDetailsLoading && <div>Loading venue details…</div>}

              {!slotDetailsLoading && slotDetails.map((detail) => {
                const court = courtById.get(detail.venue_id);
                const label = court ? `${court.label}` : detail.venue_id;

                return (
                  <div
                    key={`${detail.venue_id}_${detail.date}_${detail.time}`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 16,
                      paddingBottom: 12,
                      borderBottom: "1px solid rgba(255,255,255,0.08)",
                      fontSize: 16,
                      fontWeight: 600,
                    }}
                  >
                    <a
                      href={detail.booking_url}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        color: "rgba(0, 220, 255, 1)",
                        textDecoration: "none",
                      }}
                    >
                      {label}
                    </a>

                    <div
                      style={{
                        minWidth: 24,
                        textAlign: "right",
                        color: "rgba(0, 220, 140, 1)",
                        marginRight: 10,
                      }}
                    >
                      {detail.count}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className="matching-venues">
        <b>Matching venues ({matchingCourts.length}):</b>{" "}
        {matchingCourts.length ? matchingCourts.map((court, index) => {
          const scan = scanStyles[scanStatuses[court.id]];
          const label = scan?.label ?? "No scan result yet";
          return (
            <Fragment key={court.id}>
              {index > 0 && ", "}
              <span style={{ color: scan?.color }} aria-description={label}>
                {court.label}
              </span>
            </Fragment>
          );
        }) : "No venues match these filters."}
      </div>
    </div>
  );
}
