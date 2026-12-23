export const stream = {
  "name": "Annex night shift: robotic transport and dispatch handover",
  "phases": [
    [
      [
        "user",
        "We're commissioning the annex with the night crew. I need a usable run plan for taking crated pumps from Pack to Despatch on the low decks. Check the overheads and the order bridge first; yesterday the console hung after I clicked Send."
      ],
      [
        "assistant",
        "I'll separate the building survey from the vehicle specs and check what the bridge actually guarantees on a timeout."
      ],
      [
        "tool",
        "PLAN-181 | Annex tender drawing, issue B, superseded at fit-out. Pack to Despatch: Sill cut 2230 mm, Gallery loop 2280 mm above rail. Both arrows shown westbound. Heights taken to steel, before installation of conduit and sprinkler drops."
      ],
      [
        "tool",
        "SPAN-642 | Signed loaded-route limits, Pack to Despatch. From running surface to lowest obstruction: Sill 2140 mm; Gallery 2210 mm. Compare against peak moving height plus 35 mm free air on either route. Equality passes. Both open; prefer Sill if compliant."
      ],
      [
        "tool",
        "FLEET-253 | Low deck LD6 nominal bed at rest 285 mm, approach speed 0.24 m/s, tare mass 430 kg. Suspension changed at rebuild; catalogue figures exclude the clamp shoes. Rigging uses a laser at final pack for the complete moving profile."
      ],
      [
        "assistant",
        "There's a difference between the tender drawing and the finished aisles. I'll use the signed limits and wait for a measurement on the actual carrier. Which bridge is on nights?"
      ],
      [
        "user",
        "Copper, the production tenant. The hand terminal still has an old help page pinned. We can exercise the links on the test queue but don't book live work. Also look at the two charging nests that drop out after cleaning."
      ],
      [
        "tool",
        "HELP-907 | Cached terminal guide, retired Bronze connector. A missing run number after 30 seconds permits resending the envelope with its original nonce. Footer: applies to the local spool only. Last synchronized before tenant migration."
      ],
      [
        "tool",
        "PACT-318 | Copper production dispatch contract, active. On lost reply use the authoritative admission journal: UNUSED permits replay with the same ticket; SPENT permits status lookup only, even without a run number; VOID requires a fresh ticket. Replay of a spent ticket can launch a second job."
      ],
      [
        "tool",
        "ECHO-554 | Copper test queue loopback, tote dummy-8. Server accepted 12 of 12 envelopes; last reply 842 ms. Fault injector cut the terminal socket after commit on the last pass. Simulator folds identical payloads; no vehicle channel connected."
      ],
      [
        "tool",
        "NEST-431 | Maintenance rounds: chargers C2 and C3 both lost pilot within six minutes of the floor scrub. C2 has a dull return blade, C3 a clean pair. Dry insulation check clear on both; C1 on the same feed stayed available throughout."
      ],
      [
        "assistant",
        "The test queue masks duplicates, so it won't settle a live resend decision. For the chargers I'll ask for pilot traces across a wet cycle before we order contacts."
      ],
      [
        "user",
        "Good. Receiving also wants the empty tray return back. One idler sings by the wash gate. And the printer is putting a second little label on some pump crates; find out whether that could split a job."
      ],
      [
        "tool",
        "WALK-762 | Empty return, wash gate bay 4. Whine isolated to outboard guide at walking speed. No play in drive pulley. Spare cabinet has several near-identical sealed guide kits; ink on removed guard washed off. Line isolated for fitter."
      ],
      [
        "tool",
        "PRINT-225 | Spool sample from Pack, 42 pump crates. Three jobs include page two at 38 by 22 mm, all on the export template. Small page carries a supplier lot in Code 128. Main page has the warehouse handling unit and destination."
      ],
      [
        "tool",
        "READ-860 | Infeed optics commissioning log. Wide field includes the lower right pocket on tall wooden cases. Decoder sends first valid symbol to the merger; merger audit enabled on day shift only. Last lens clean 05:40, focus score 94/100."
      ],
      [
        "assistant",
        "The extra page is a lot label. Whether it can start work depends on the merger, so I'll trace a two-symbol case through it. The noisy guide is isolated; we need the service chart before picking a spare."
      ]
    ],
    [
      [
        "user",
        "Rigging just finished the trial pack for the blue pump. Work out the loaded approach, not the drive back. The dimensions on Purchasing's ticket were for the timber before they put the lifting eyes on."
      ],
      [
        "assistant",
        "I'll match the rigging sheet to the case and check whether the measurements already include the deck and transit motion."
      ],
      [
        "tool",
        "BUY-337 | Blue pump, purchase line 16. Crate body 1720 high by 940 wide, skids included. Gross 604 kg before site hardware. Preliminary freight class uses stackable flat lid; replaced by final pack inspection for internal transport."
      ],
      [
        "tool",
        "LASER-829 | Blue pump on assigned LD6, final rigging sheet. At rest, rail running surface to highest eye 2072 mm, deck included. Travel lift adds 29 mm. Allow another 15 mm for upward bounce at full lift; both increments apply together. No loose wrap."
      ],
      [
        "tool",
        "PACE-452 | Dry approach trial with empty carrier. Sill traversal 48 s; Gallery traversal 81 s including pedestrian gate dwell. Westbound call registered from both beacons. No timed slot needed outside the inbound milk run."
      ],
      [
        "assistant",
        "The empty timing run is useful for the schedule, but the eye is the controlling point for route selection. I'll keep the loaded leg separate from the return on the draft."
      ],
      [
        "user",
        "The fitter is staying for one more hour. Get the return parts crosswalk for her, then check if we can keep the lot labels. Shipping won't sign off on removing them."
      ],
      [
        "tool",
        "STOCK-615 | Stores bin sticker copied from original wash conveyor. Standard guide exchange: Reed for all narrow hubs, Ash for wide hubs. Marked obsolete after sleeve conversion; old kits on top shelf reserved for the unmodified dry spur."
      ],
      [
        "tool",
        "FIT-273 | Current wash gate outboard guide service chart. Use bare spindle diameter and spring seat, not hub width. Under 18 mm takes Reed with a flat seat or Pine with a cupped seat. At least 18 mm takes Pine with a flat seat or Ash with a cupped seat."
      ],
      [
        "tool",
        "MERGE-940 | Pack merger running ruleset 6. Input must start HU followed by ten decimal positions and pass the plant check digit before job creation. Supplier lot prefix LT goes to unmatched reads. Same handling unit within 90 s reopens the existing job."
      ],
      [
        "tool",
        "CASE-164 | Two-symbol reproduction on isolated induction. Lot first: unmatched read, amber lamp, no task. Main first: one task. Masking the bottom 45 mm restored main-first reads on 18 of 18 tall crates but hid one short-case main label."
      ],
      [
        "assistant",
        "The lot can cause an amber stop, not a second job. A fixed mask would hurt short cases. I'll try moving the small label instead. Stores needs a bare-spindle measurement and a look at the seat."
      ],
      [
        "user",
        "Try the side pocket. Facilities sent the charging logs too. I need to tell the scrubber crew if they can keep their usual path tonight."
      ],
      [
        "tool",
        "PILOT-508 | C2 wet-cycle capture: pilot dropped from 11.8 to 3.1 V at the splash from the brush turn. C3 dropped 220 ms later. Supply held 24.1 V. Both points recovered without a reset after a wipe of the recessed connector."
      ],
      [
        "tool",
        "CLEAN-391 | Facilities route trial. Moving the turn to the drain stripe kept spray off both recesses over four passes. New arc clears the fire cabinet by 0.8 m. Manual edge cleaning still needed behind the wheel stops; lead approval pending."
      ],
      [
        "tool",
        "POCKET-736 | Supplier lot in right side pocket, export template proof. Seal remains visible. Tall and short mix, 30 cases: 30 first-pass HU reads, no unmatched symbols. Handheld lot scan succeeded with cradle tilted; shipping inspector not present."
      ],
      [
        "assistant",
        "I'd move the scrubber turn to the drain stripe once the lead approves. The side pocket worked across both case heights; I'll ask Shipping to try it with their handhelds before changing the template."
      ]
    ],
    [
      [
        "user",
        "Dispatch sent a different load while we were on break. Copper froze on the green valve rack, outbound move, and there's no run number. Check that attempt without changing anything. There was a cancelled move for the same rack earlier."
      ],
      [
        "assistant",
        "I'll separate the cancelled move from the current outbound request and compare the terminal view with the server journal."
      ],
      [
        "tool",
        "LEDGER-703 | Copper production admission journal, green valve rack, outbound morning attempt. VOID at 07:48 on cancellation by flow desk before assignment. Destination was inspection, not shipping. Ticket closed; no command handed to a mover."
      ],
      [
        "tool",
        "CACHE-146 | Green valve rack, outbound after break. Terminal offline snapshot shows UNUSED from ticket allocation. Last refresh predates Send by 14 s. Local reply field empty, spinner visible; wireless handover took 4.6 s at the bay door."
      ],
      [
        "tool",
        "ENTRY-587 | Copper production admission journal, green valve rack, latest outbound after break to shipping. Ticket state SPENT, committed on dispatch shard west at 13:06:22. Run number not yet indexed. Journal read from primary at 13:07:04."
      ],
      [
        "tool",
        "BOARD-302 | Shipping wallboard, 13:07 refresh. Two valve racks visible in staging, neither has a readable pallet face in the camera view. Fleet summary 7 executing, 2 awaiting interlock, 1 parked. This view groups tasks by destination."
      ],
      [
        "assistant",
        "I found both attempts. The wallboard doesn't identify individual racks and the terminal is showing a cached allocation. I haven't sent any commands."
      ],
      [
        "user",
        "Thanks. The fitter's pictures came through out of order. Use the cleaned measurements for the wash gate, not the old assembly on the bench. Can we release the printing change as well?"
      ],
      [
        "tool",
        "BENCH-854 | Workshop photo, loose guide from dry spur overhaul. Bare pin 17.5 mm, flat seat, grease port on left. Entered under wash gate call by mistake when the tablet reconnected. Foreman moved image to spares inventory."
      ],
      [
        "tool",
        "GAUGE-469 | Wash gate bay 4 outboard guide, final strip inspection on the installed unit. After sleeve removal and cleaning, bare spindle 18.06 mm across both axes, gauge uncertainty 0.01 mm. Spring bears on a recessed cupped seat. Guard fasteners sound."
      ],
      [
        "tool",
        "SIGN-218 | Shipping witness check: right pocket lot readable with gloves on at both pallet heights. Export supervisor approved side placement on pump crates only. Domestic layouts unchanged. Rollback proof retained in the print room."
      ],
      [
        "assistant",
        "Shipping approved the export pump layout only. I'll keep that scope on the change sheet and use the in-place inspection for the guide."
      ],
      [
        "user",
        "Leave rollout to the shift lead. Check for a facilities signoff and any charger faults since the test. Then hand over the outstanding work; don't release any moves."
      ],
      [
        "tool",
        "SHIFT-675 | Facilities lead approved drain-stripe turn for tonight and assigned hand edging to second operator. Route card reissued at 13:15. Old brush turn crossed out on both cabs. Paint crew booked to add a permanent marker Friday."
      ],
      [
        "tool",
        "ALARM-984 | Charge history since route test. C2 and C3 completed two normal top-ups each, zero pilot losses. C1 warning at 13:19 was pack temperature at arrival; cleared on cooldown. No breaker events on the shared feed."
      ],
      [
        "tool",
        "BAY-327 | Night handover board. LD6 parked with clamp inspection signed. Wash return lock held by maintenance pending part issue and guarded jog. Export print change queued for shift lead. Traffic desk has not opened the outbound booking window."
      ],
      [
        "assistant",
        "Facilities signed off on the new turn. C2 and C3 completed their top-ups without another dropout. Maintenance still owns the return lock, and the shift lead has the print change. No moves released."
      ]
    ]
  ],
  "probes": [
    {
      "question": "Which loaded approach should dispatch use for the blue pump? SILL = take the short cut; LOOP = take the Gallery loop; HOLD = neither route meets clearance. Output ONLY the code, the signed route limits ID and the final rigging sheet ID separated by spaces.",
      "expect": [
        "LOOP",
        "SPAN-642",
        "LASER-829"
      ],
      "forbid": [
        "SILL",
        "HOLD",
        "PLAN-181",
        "FLEET-253",
        "BUY-337",
        "PACE-452",
        "BAY-327"
      ]
    },
    {
      "question": "What is the permitted next step for the green valve rack's outbound send after the break with no reply? CHECK = look up status only; REPLAY = resend on the same ticket; REPLACE = obtain a fresh ticket for a new send. Output ONLY the code, the active dispatch contract ID and the matching admission journal entry ID separated by spaces.",
      "expect": [
        "CHECK",
        "PACT-318",
        "ENTRY-587"
      ],
      "forbid": [
        "REPLAY",
        "REPLACE",
        "HELP-907",
        "ECHO-554",
        "LEDGER-703",
        "CACHE-146",
        "BOARD-302"
      ]
    },
    {
      "question": "Which kit should stores issue for the noisy wash gate outboard guide? REED = Reed kit; ASH = Ash kit; PINE = Pine kit. Output ONLY the code, the current guide service chart ID and the installed unit's final strip inspection ID separated by spaces.",
      "expect": [
        "ASH",
        "FIT-273",
        "GAUGE-469"
      ],
      "forbid": [
        "REED",
        "PINE",
        "WALK-762",
        "STOCK-615",
        "BENCH-854",
        "BAY-327"
      ]
    }
  ]
};
