import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';

export default function Home() {
  return (
    <div className="sky page">
      <Nav active="home" />
      <main className="hero">
        <h1 className="ext">Know your worth.</h1>
      </main>
      <Footer />
    </div>
  );
}
