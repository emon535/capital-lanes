import Link from "next/link";
import { DriverForm } from "@/components/admin/Forms";

export const metadata = { title: "Add driver" };

export default function NewDriver() {
  return (
    <>
      <div className="adm-top">
        <div>
          <div className="sub" style={{ marginBottom: 6 }}>
            <Link href="/admin/drivers" className="gold">
              ← Drivers
            </Link>
          </div>
          <h1>Add driver</h1>
          <div className="sub">Only name and mobile are required. Licence dates turn on expiry warnings.</div>
        </div>
      </div>
      <DriverForm />
    </>
  );
}
