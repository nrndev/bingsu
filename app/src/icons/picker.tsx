// The 24 icons a folder can have (src/folderRules.ts PICKER). They stay still and are used nowhere else,
// so a folder never looks like one of Bingsu's own pages (tests/folders.test.ts checks).
import {
  Bookmark, BookOpen, Briefcase, Building2, ChartLine, Code, Coffee, Flag, FlaskConical, Gavel, Globe, GraduationCap,
  Handshake, Heart, Landmark, Lightbulb, Megaphone, Palette, PenTool, Plane, Rocket, Scale, Star, Target, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  briefcase: Briefcase, "building-2": Building2, handshake: Handshake, target: Target, rocket: Rocket, lightbulb: Lightbulb,
  megaphone: Megaphone, "chart-line": ChartLine, scale: Scale, gavel: Gavel, landmark: Landmark, "graduation-cap": GraduationCap,
  "book-open": BookOpen, code: Code, palette: Palette, "pen-tool": PenTool, "flask-conical": FlaskConical, globe: Globe,
  plane: Plane, coffee: Coffee, heart: Heart, star: Star, flag: Flag, bookmark: Bookmark,
};

export function PickerIcon({ name, className = "i" }: { name: string; className?: string }) {
  const Icon = ICONS[name];
  return Icon ? <Icon className={className} aria-hidden /> : null;
}
