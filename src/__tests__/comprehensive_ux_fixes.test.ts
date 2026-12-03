import { describe, it, expect } from "vitest";
import { sanitizeToAnonymousProfile } from "@/lib/privacy";
import { purchaseOrderSchema } from "@/lib/validations";
import { createProductListing, updateProductListing } from "@/services/product.service";
import { createPurchaseOrder } from "@/services/order.service";
import { sendRelayMessage, getConversationMessages } from "@/services/message.service";
import { store } from "@/services/store";

describe("Comprehensive UX & Business Logic Fixes", () => {
  it("Req 18: accurately reflects verification status across newly registered, email-only, phone-only, and identity-verified users", () => {
    const unknown = sanitizeToAnonymousProfile(null);
    expect(unknown.isVerified).toBe(false);

    // Newly registered user
    const newUser = sanitizeToAnonymousProfile({
      id: "usr_new_1",
      emailVerified: null,
      phone: null,
      anonymousProfile: {
        userId: "usr_new_1",
        alias: "CampusPeer-1001",
        isVerified: false,
      },
    });
    expect(newUser.isVerified).toBe(false);

    // Email verified only (no identity verification)
    const emailOnlyUser = sanitizeToAnonymousProfile({
      id: "usr_email_1",
      emailVerified: new Date(),
      phone: null,
      anonymousProfile: {
        userId: "usr_email_1",
        alias: "CampusPeer-1002",
        isVerified: false,
      },
    });
    expect(emailOnlyUser.isVerified).toBe(false);

    // Phone verified only (no identity verification)
    const phoneOnlyUser = sanitizeToAnonymousProfile({
      id: "usr_phone_1",
      emailVerified: null,
      phone: "+919999999999",
      anonymousProfile: {
        userId: "usr_phone_1",
        alias: "CampusPeer-1003",
        isVerified: false,
      },
    });
    expect(phoneOnlyUser.isVerified).toBe(false);

    // Identity verified
    const verifiedUser = sanitizeToAnonymousProfile({
      id: "usr_verified_1",
      anonymousProfile: {
        userId: "usr_verified_1",
        alias: "CampusPeer-2002",
        isVerified: true,
      },
    });
    expect(verifiedUser.isVerified).toBe(true);
  });

  it("Req 19: validates Campus Handover (free) vs Address Delivery (₹99), conditional address, and rejects disabled shipping methods", async () => {
    const handoverParsed = purchaseOrderSchema.safeParse({
      productId: "prod_test_ship",
      shippingMethod: "CAMPUS_HANDOVER",
      deliveryAddress: "",
    });
    expect(handoverParsed.success).toBe(true);

    const badAddressParsed = purchaseOrderSchema.safeParse({
      productId: "prod_test_ship",
      shippingMethod: "ADDRESS_DELIVERY",
      deliveryAddress: "short",
    });
    expect(badAddressParsed.success).toBe(false);

    const validAddressParsed = purchaseOrderSchema.safeParse({
      productId: "prod_test_ship",
      shippingMethod: "ADDRESS_DELIVERY",
      deliveryAddress: "Room 402, Hostel Block B, North Campus 110007",
    });
    expect(validAddressParsed.success).toBe(true);

    // 1. Product supporting pickup & delivery -> Campus Handover (₹0)
    const handoverProdId = `prod_ship_handover_${Date.now()}`;
    // 2. Product supporting ONLY delivery (pickupAvailable: false) -> rejects CAMPUS_HANDOVER
    const deliveryOnlyProdId = `prod_ship_delivery_${Date.now()}`;

    store.updateDB((db) => {
      db.products.push(
        {
          id: handoverProdId,
          title: "Test Camera For Sale",
          description: "Test sale item",
          categoryId: "cat_electronics",
          categorySlug: "electronics",
          ownerId: "usr_vendor_1",
          conditionGrade: "Excellent",
          rentalPriceDaily: 0,
          rentalPriceWeekly: 0,
          buyPrice: 12000,
          mrpReference: 18000,
          deposit: 0,
          isRentable: false,
          isPurchasable: true,
          isAvailable: true,
          isPaused: false,
          pickupAvailable: true,
          deliveryAvailable: true,
          campusHub: "Central Handover Point • Zone 1",
          images: [{ id: "img_1", url: "https://images.unsplash.com/photo-1516035069371-29a1b244cc32", isPrimary: true }],
        },
        {
          id: deliveryOnlyProdId,
          title: "Delivery Only Item",
          description: "No campus pickup",
          categoryId: "cat_electronics",
          categorySlug: "electronics",
          ownerId: "usr_vendor_1",
          conditionGrade: "Good",
          rentalPriceDaily: 0,
          rentalPriceWeekly: 0,
          buyPrice: 5000,
          mrpReference: 8000,
          deposit: 0,
          isRentable: false,
          isPurchasable: true,
          isAvailable: true,
          isPaused: false,
          pickupAvailable: false,
          deliveryAvailable: true,
          campusHub: "Central Handover Point • Zone 1",
          images: [{ id: "img_2", url: "https://images.unsplash.com/photo-1516035069371-29a1b244cc32", isPrimary: true }],
        }
      );
    });

    const handoverOrder = await createPurchaseOrder({
      productId: handoverProdId,
      buyerId: "usr_default_demo",
      shippingMethod: "CAMPUS_HANDOVER",
    });
    expect(handoverOrder.deliveryFee).toBe(0);
    expect(handoverOrder.totalAmount).toBe(12000);
    expect(handoverOrder.deliveryAddress).toContain("Campus Handover");

    await expect(
      createPurchaseOrder({
        productId: deliveryOnlyProdId,
        buyerId: "usr_default_demo",
        shippingMethod: "CAMPUS_HANDOVER",
      })
    ).rejects.toThrow("Free Campus Handover is not supported");

    const deliveryOrder = await createPurchaseOrder({
      productId: deliveryOnlyProdId,
      buyerId: "usr_default_demo",
      shippingMethod: "ADDRESS_DELIVERY",
      deliveryAddress: "Hostel 4, Room 212, University Campus 110007",
    });
    expect(deliveryOrder.deliveryFee).toBe(99);
    expect(deliveryOrder.totalAmount).toBe(5099);
  });

  it("Req 10 & Listing Flow: preserves Electronics and Academic categories, specs, MRP, and edits across rent/sell/both", async () => {
    const electronics = await createProductListing(
      {
        title: "Test MacBook Air M2",
        description: "Electronics listing test",
        categoryId: "cat_electronics",
        conditionGrade: "Excellent",
        listingType: "rent",
        rentalPriceDaily: 500,
        rentalPriceWeekly: 2500,
        mrpReference: 95000,
        deposit: 5000,
        campusHub: "Central Verified Locker • Hub A",
        images: ["https://images.unsplash.com/photo-1517336714731-489689fd1ca8"],
        specs: { RAM: "16GB", Storage: "512GB SSD" },
      },
      "usr_default_demo"
    );

    expect(electronics.categoryId).toBe("cat_electronics");
    expect(electronics.categorySlug).toBe("electronics");
    expect(electronics.isRentable).toBe(true);
    expect(electronics.isPurchasable).toBe(false);
    expect(electronics.mrpReference).toBe(95000);
    expect(electronics.specs).toEqual({ RAM: "16GB", Storage: "512GB SSD" });

    const academic = await createProductListing(
      {
        title: "TI-Nspire CX II CAS",
        description: "Academic calculator",
        categoryId: "cat_education",
        conditionGrade: "Good",
        listingType: "both",
        rentalPriceDaily: 120,
        rentalPriceWeekly: 450,
        buyPrice: 9500,
        mrpReference: 14500,
        deposit: 1500,
        campusHub: "Academic Handover Desk",
        images: ["https://images.unsplash.com/photo-1594980596870-8aa52a78d8cd"],
        specs: { Model: "CX II CAS" },
      },
      "usr_default_demo"
    );

    expect(academic.categoryId).toBe("cat_education");
    expect(academic.categorySlug).toBe("education");
    expect(academic.isRentable).toBe(true);
    expect(academic.isPurchasable).toBe(true);
    expect(academic.buyPrice).toBe(9500);

    const edited = await updateProductListing(
      academic.id,
      { title: "TI-Nspire CX II CAS (Updated)", specs: { Model: "CX II CAS", Case: "Included" } },
      "usr_default_demo"
    );
    expect(edited?.title).toBe("TI-Nspire CX II CAS (Updated)");
    expect(edited?.categoryId).toBe("cat_education");
  });

  it("Req 17: stores and retrieves multiple relay messages without duplication", async () => {
    const counterparty = `usr_audit_peer_${Date.now()}`;
    const m1 = await sendRelayMessage({
      senderId: "usr_default_demo",
      receiverId: counterparty,
      content: "Is this available today?",
    });
    const m2 = await sendRelayMessage({
      senderId: "usr_default_demo",
      receiverId: counterparty,
      content: "Does it include the charger?",
    });

    const convo = await getConversationMessages("usr_default_demo", counterparty);
    const ids = convo.map((m: any) => m.id);
    expect(ids).toContain(m1.id);
    expect(ids).toContain(m2.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
