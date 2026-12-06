import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "../ui/accordion.tsx";
import { FAQ } from "./content.ts";

/**
 * Accordion FAQ; answers stay in the served HTML (hiddenUntilFound) for indexing and find-in-page.
 * `items`: the FAQ of another page (scanner); defaults to the home page one.
 */
export default function Faq({ items = FAQ }: { items?: { q: string; a: string }[] }) {
  return (
    <Accordion defaultValue={[0]}>
      {items.map((f, i) => (
        <AccordionItem key={f.q} value={i}>
          <AccordionTrigger>{f.q}</AccordionTrigger>
          <AccordionContent hiddenUntilFound>
            <p>{f.a}</p>
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}
