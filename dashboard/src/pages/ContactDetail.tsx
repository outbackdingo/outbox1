import { ContactPage } from "../components/audience/ContactPanel";

/* #/contacts/:id and #/audience/contacts/:id: the full contact page (the drawer is the quick view). */
export default function ContactDetail({ id }: { id: string }) {
  return <ContactPage id={id} />;
}
