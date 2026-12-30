export type Option = { value: string; label: string };
export type Selection = {
  title: "Venues" | "Indoors" | "Floodlights" | "Court Quality" | "Free Courts" | "Tower Hamlets"
    | "Travel Distance" | "Travel Difficulty" | "Travel Price (£)";
  options: Option[];
  selectedValues: string[];
  listMultipleSelections?: boolean;
};

function selectedLabels({ options, selectedValues }: Selection) {
  return options.filter(option => selectedValues.includes(option.value)).map(option => option.label);
}

export function dropdownSummary(filter: Selection) {
  const { options, selectedValues, listMultipleSelections } = filter;
  if (!options.length) return "No matching venues";
  if (selectedValues.length === options.length) return "All";
  if (selectedValues.length > 1 && !listMultipleSelections) return "Multiple";
  const labels = selectedLabels(filter);
  return labels.length <= 2 ? labels.join(", ") : `${labels[0]}, ${labels[1]} + ${labels.length - 2} more`;
}

export function filterBadge(filter: Selection) {
  const { options, selectedValues, title } = filter;
  if (!selectedValues.length || selectedValues.length === options.length) return null;

  const labels = selectedLabels(filter);
  const yes = labels[0] === "Yes";
  switch (title) {
    case "Venues": return labels.length === 1 ? labels[0] : `${labels.length} venues`;
    case "Indoors": return yes ? "Indoor courts" : "Outdoor courts";
    case "Floodlights": return yes ? "With floodlights" : "No floodlights";
    case "Court Quality": return `Quality · ${labels.join(", ")}`;
    case "Free Courts": return yes ? "Free courts" : "Paid courts";
    case "Tower Hamlets": return yes ? "Tower Hamlets" : "Outside Tower Hamlets";
    case "Travel Difficulty": return `${labels[0]} travel`;
    case "Travel Distance":
      if (labels.length === 3 && !labels.includes("1h+")) return "Travel under 1h";
      return `Distance · ${labels.join(", ").replace(/ - /g, "–")}`;
    case "Travel Price (£)": return `Price (£) · ${labels.join(", ").replace(/ - /g, "–")}`;
  }
}
