import { Button } from "@/features/core/ui/coss/button";
import { ArrowDownUpIcon, CopyIcon, PencilIcon } from "@/features/icons/ui";
import {
  Card,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@/features/core/ui/coss/card";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuIconItem,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
} from "./index";

export function ResponsiveMenuExamples() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Responsive menu</h2>
        </CardTitle>
      </CardHeader>
      <CardPanel>
        <div className="flex flex-wrap gap-2">
          <Menu>
            <MenuTrigger render={<Button variant="outline" />}>
              View options
            </MenuTrigger>
            <MenuPopup aria-label="View options">
              <MenuGroup>
                <MenuGroupLabel>Display</MenuGroupLabel>
                <MenuCheckboxItem defaultChecked>
                  Show previews
                </MenuCheckboxItem>
              </MenuGroup>
              <MenuSeparator />
              <div className="flex flex-wrap items-center gap-1">
                <MenuItem className="flex-1">
                  <CopyIcon />
                  Copy
                </MenuItem>
                <MenuIconItem label="Edit copy template">
                  <PencilIcon />
                </MenuIconItem>
              </div>
              <MenuSub>
                <MenuSubTrigger>
                  <ArrowDownUpIcon />
                  Sort
                </MenuSubTrigger>
                <MenuSubPopup>
                  <MenuItem>Newest first</MenuItem>
                  <MenuItem>Oldest first</MenuItem>
                </MenuSubPopup>
              </MenuSub>
            </MenuPopup>
          </Menu>
          <Menu keepSheetMounted>
            <MenuTrigger render={<Button variant="outline" />}>
              Kept on phones
            </MenuTrigger>
            <MenuPopup aria-label="Kept on phones">
              <MenuItem>
                <CopyIcon />
                Copy
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </CardPanel>
    </Card>
  );
}
