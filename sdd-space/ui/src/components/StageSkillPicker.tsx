import { BlocksIcon, ChevronDownIcon } from "lucide-react";
import type { SkillSummary } from "../types/workspace";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Badge } from "./Badge";

/** Picks the skills a stage hands off to. Names a skill that is not installed as missing rather than dropping it. */
export function StageSkillPicker({
  value,
  skills,
  onChange,
  className,
  capability = false,
}: {
  value: string[];
  skills: SkillSummary[];
  onChange: (next: string[]) => void;
  className?: string;
  capability?: boolean;
}) {
  const choices = capability
    ? [...new Set(skills.flatMap((skill) => skill.capabilities || []))].sort().map((name) => ({ name, title: "" }))
    : skills;
  const installed = new Set(choices.map((choice) => choice.name));
  const missing = value.filter((name) => !installed.has(name));
  const noun = capability ? "capability" : "skill";
  const plural = capability ? "capabilities" : "skills";
  const missingLabel = capability ? "no installed provider" : "missing";
  const toggle = (name: string) =>
    onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]);

  return (
    <div className={cn("grid gap-1.5", className)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="w-full justify-between">
            <span className="flex min-w-0 items-center gap-1.5">
              <BlocksIcon className="size-3.5 opacity-70" />
              {value.length ? `${value.length} ${value.length === 1 ? noun : plural}` : `No ${noun}`}
            </span>
            <ChevronDownIcon className="size-3.5 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
          <DropdownMenuLabel>{capability ? "Capabilities requested" : "Skills used in this stage"}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {choices.map((skill) => (
            <DropdownMenuCheckboxItem
              key={skill.name}
              checked={value.includes(skill.name)}
              onCheckedChange={() => toggle(skill.name)}
              onSelect={(event) => event.preventDefault()}
            >
              <span className="grid min-w-0">
                <span className="truncate font-mono text-xs">{skill.name}</span>
                {skill.title ? <span className="truncate text-[11px] text-muted-foreground">{skill.title}</span> : null}
              </span>
            </DropdownMenuCheckboxItem>
          ))}
          {missing.map((name) => (
            <DropdownMenuCheckboxItem
              key={name}
              checked
              onCheckedChange={() => toggle(name)}
              onSelect={(event) => event.preventDefault()}
            >
              <span className="truncate font-mono text-xs text-destructive">
                {name} · {missingLabel}
              </span>
            </DropdownMenuCheckboxItem>
          ))}
          {choices.length === 0 && missing.length === 0 ? (
            <span className="block px-2 py-1.5 text-xs text-muted-foreground">No {plural} available.</span>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {value.length ? (
        <div className="flex flex-wrap gap-1">
          {value.map((name) => (
            <Badge key={name} tone={installed.has(name) ? "teal" : "rose"}>
              {name}
              {installed.has(name) ? "" : ` · ${missingLabel}`}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}
