import { StealApp } from "@/components/steal/steal-app";
import { isClerkConfigured } from "@/lib/clerk/env";

export default function Home() {
  return <StealApp clerkEnabled={isClerkConfigured()} />;
}
