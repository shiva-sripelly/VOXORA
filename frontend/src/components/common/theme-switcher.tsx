import { Check, Contrast } from "lucide-react";
import { setTheme, themeOptions, useThemePreference } from "@/styles/theme";
import {
  Dropdown,
  DropdownItemIndicator,
  DropdownRadioGroup,
  DropdownRadioItem,
} from "../ui/overlays";

export function ThemeSwitcher() {
  const preference = useThemePreference();
  return (
    <Dropdown
      trigger={
        <button type="button" className="icon-button" aria-label="Theme">
          <Contrast size={18} aria-hidden />
        </button>
      }
    >
      <DropdownRadioGroup
        aria-label="Color theme"
        value={preference}
        onValueChange={setTheme}
      >
        {themeOptions.map(({ label, value }) => (
          <DropdownRadioItem key={value} value={value} className="menu-item">
            {label}
            <DropdownItemIndicator>
              <Check size={16} aria-hidden />
            </DropdownItemIndicator>
          </DropdownRadioItem>
        ))}
      </DropdownRadioGroup>
    </Dropdown>
  );
}
