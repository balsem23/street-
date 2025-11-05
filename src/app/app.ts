import { Component } from '@angular/core';
// Remove RouterOutlet if you’re not using routes
import { SceneComponent } from './scene/scene';   // ✅ import the standalone component

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [SceneComponent],                      // ✅ register it here
  templateUrl: './app.html',
  styleUrl: './app.scss'
})
export class App {}
