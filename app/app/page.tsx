import { redirect } from "next/navigation";

/**
 * The installed app's start page (public/manifest.json start_url).
 *
 * The middleware answers /app before this renders: a signed-in user goes to
 * their dashboard, everyone else to /login. This page only runs if that is
 * ever skipped, and then it sends the person to sign in, never to the
 * marketing landing page.
 */
export default function AppStart() {
    redirect("/login");
}
